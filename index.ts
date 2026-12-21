import {
  LitElement,
  html,
  css,
  nothing,
  CSSResultGroup,
  PropertyValues,
} from 'lit';
import { property, state } from 'lit/decorators.js';

import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';
import cola from 'cytoscape-cola';
import coseBilkent from 'cytoscape-cose-bilkent';
import klay from 'cytoscape-klay';

import { computeStarPositions } from './star-layout';

function registerExtension(ext: any): void {
  const plugin = ext?.default ?? ext;
  if (typeof plugin === 'function') {
    try {
      cytoscape.use(plugin);
    } catch {
      // Extension already registered
    }
  }
}
registerExtension(dagre);
registerExtension(cola);
registerExtension(coseBilkent);
registerExtension(klay);

type LayoutName =
  | 'star'
  | 'dagre'
  | 'concentric'
  | 'breadthfirst'
  | 'cose-bilkent'
  | 'cola'
  | 'circle'
  | 'preset';

interface CytoscapeCardConfig {
  type: 'cytoscape-card';
  entity?: string;
  style?: any;
  layout?: LayoutName;
  center_node?: string;
  direction?: 'horizontal' | 'vertical';
  layout_options?: Record<string, any>;
}

class CytoscapeNetwork extends LitElement {
  @property({ attribute: false }) public elements: any[] = [];
  @property({ attribute: false }) public options: Record<string, any> = {};
  @property({ attribute: false }) public layoutName: LayoutName = 'star';
  @property({ attribute: false }) public centerNode = '';
  @property({ attribute: false }) public direction: 'horizontal' | 'vertical' =
    'vertical';
  @property({ attribute: false }) public layoutOptions: Record<string, any> =
    {};

  public cy: any = null;

  private _graphElement: HTMLElement | null = null;
  private _resizeObserver: ResizeObserver | null = null;
  private _resizeTimer: number | undefined;
  private _starPositionsCache: Map<string, { x: number; y: number }> | null =
    null;
  private _lastLayoutKey = '';
  private _lastStyleJson = '';
  private _hasUserInteracted = false;

  private _onScroll = () => {
    if (this.cy) this.cy.resize();
  };

  // Custom wheel zoom handler: cytoscape's built-in wheel handler needs many
  // notches to calibrate and feels unresponsive. We handle wheel zoom directly
  // and stop propagation so cytoscape's capture-phase handler doesn't also run.
  private _onWheel = (e: WheelEvent) => {
    if (!this.cy || !this._graphElement) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this._hasUserInteracted = true;

    const unit =
      e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; // lines / pages -> px
    const dy = Math.max(-240, Math.min(240, e.deltaY * unit));
    if (!dy) return;

    const rect = this._graphElement.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const factor = Math.exp(-dy * 0.0015);
    const cy = this.cy;
    const newZoom = Math.max(
      cy.minZoom(),
      Math.min(cy.maxZoom(), cy.zoom() * factor)
    );
    cy.zoom({
      level: newZoom,
      renderedPosition: { x, y },
    });
  };

  layout() {
    const opts = this.layoutOptions || {};
    switch (this.layoutName) {
      case 'star': {
        this._starPositionsCache = null;
        return {
          name: 'preset',
          positions: (node: any) => {
            if (
              !this._starPositionsCache &&
              node &&
              typeof node.cy === 'function'
            ) {
              this._starPositionsCache = computeStarPositions(
                node.cy(),
                this.centerNode || undefined,
                opts
              );
            }
            const pos = this._starPositionsCache?.get(node.id());
            return pos ?? { x: 0, y: 0 };
          },
          fit: true,
          padding: Number(opts.padding ?? 28),
          animate: false,
          ...opts,
        };
      }
      case 'concentric':
        return {
          name: 'concentric',
          fit: true,
          padding: 28,
          minNodeSpacing: 50,
          ...opts,
        };
      case 'breadthfirst':
        return {
          name: 'breadthfirst',
          circle: true,
          fit: true,
          padding: 28,
          directed: false,
          ...opts,
        };
      case 'cose-bilkent':
        return {
          name: 'cose-bilkent',
          fit: true,
          padding: 28,
          nodeDimensionsIncludeLabels: true,
          idealEdgeLength: 140,
          nodeRepulsion: 6500,
          ...opts,
        };
      case 'cola':
        return {
          name: 'cola',
          fit: true,
          padding: 28,
          nodeSpacing: 30,
          ...opts,
        };
      case 'circle':
        return {
          name: 'circle',
          fit: true,
          padding: 28,
          ...opts,
        };
      case 'preset':
        return {
          name: 'preset',
          fit: true,
          padding: 28,
          ...opts,
        };
      case 'dagre':
      default:
        return {
          name: 'dagre',
          nodeDimensionsIncludeLabels: true,
          rankDir: this.direction === 'horizontal' ? 'LR' : 'TB',
          ...opts,
        };
    }
  }

  private _layoutKey(): string {
    return JSON.stringify({
      layoutName: this.layoutName,
      centerNode: this.centerNode,
      direction: this.direction,
      layoutOptions: this.layoutOptions || {},
    });
  }

  private _padding(): number {
    return Number(this.layoutOptions?.padding ?? 28);
  }

  private _runLayout(fit: boolean): void {
    if (!this.cy) return;
    if (this.layoutName === 'star') {
      this._starPositionsCache = null;
    }
    const layoutOpts: Record<string, any> = {
      ...this.layout(),
      fit,
    };
    if (this.layoutName === 'breadthfirst' && this.centerNode) {
      const root = this.cy.getElementById(this.centerNode);
      if (root && root.length > 0) {
        layoutOpts.roots = root;
      }
    }
    const layout = this.cy.layout(layoutOpts);
    layout.run();
  }

  private _setupCytoscape(): void {
    if (this.cy || !this._graphElement) return;
    const graph = this._graphElement;
    const userOptions = { ...(this.options || {}) };
    // Layout is managed by this component so we control when it refits.
    delete userOptions.layout;

    try {
      this.cy = cytoscape({
        container: graph,
        elements: this.elements || [],
        ...userOptions,
      });
    } catch (err) {
      console.error('Failed to initialize cytoscape', err);
      return;
    }

    this._lastStyleJson = JSON.stringify(userOptions.style || []);
    this._lastLayoutKey = this._layoutKey();

    this.cy.on('tap', 'node', (event: any) => {
      this.dispatchEvent(
        new CustomEvent('node-selected', {
          bubbles: true,
          composed: true,
          detail: event.target,
        })
      );
    });
    this.cy.on('tap', 'edge', (event: any) => {
      this.dispatchEvent(
        new CustomEvent('edge-selected', {
          bubbles: true,
          composed: true,
          detail: event.target,
        })
      );
    });

    // Remember when the user has moved the viewport so resizes and data
    // refreshes never snap them back to the fitted view.
    this.cy.on('dragpan pinchzoom', () => {
      this._hasUserInteracted = true;
    });

    // Initial layout: compute positions and fit the graph once.
    this._runLayout(true);
  }

  private _handleResize(): void {
    if (!this.cy) {
      const el = this._graphElement;
      if (el && el.clientWidth > 0 && el.clientHeight > 0) {
        this._setupCytoscape();
      }
      return;
    }

    if (this._resizeTimer !== undefined) {
      window.clearTimeout(this._resizeTimer);
    }
    this._resizeTimer = window.setTimeout(() => {
      this._resizeTimer = undefined;
      if (!this.cy) return;
      // Only resize the viewport. Refitting here would undo the user's
      // zoom/pan whenever the card or window changes size.
      this.cy.resize();
      if (!this._hasUserInteracted) {
        this.cy.fit(undefined, this._padding());
      }
    }, 100);
  }

  private _applyElements(allElements: any[]): void {
    if (!this.cy) return;
    const cy = this.cy;
    const existing = cy
      .elements()
      .filter((el: any) => el.data('ghost') !== true);
    const incomingIds = new Set(
      allElements.map((el: any) => el?.data?.id).filter(Boolean)
    );
    const toRemove = existing.filter(
      (el: any) => !incomingIds.has(el.data('id'))
    );
    const toAdd = allElements.filter(
      (el: any) =>
        el?.data?.id && existing.getElementById(el.data.id).length === 0
    );
    const toEdit = allElements.filter(
      (el: any) =>
        el?.data?.id && existing.getElementById(el.data.id).length > 0
    );

    cy.batch(() => {
      for (const el of toEdit) {
        cy.getElementById(el.data.id).json(el);
      }
      if (toRemove.length > 0) cy.remove(toRemove);
      if (toAdd.length > 0) cy.add(toAdd);
    });

    if (toAdd.length > 0 || toRemove.length > 0) {
      // Recompute positions for a changed topology, but preserve the user's
      // viewport if they have already zoomed or panned the map.
      this._runLayout(!this._hasUserInteracted);
    }
  }

  protected firstUpdated(): void {
    this._graphElement = this.renderRoot.querySelector(
      '#graph'
    ) as HTMLElement;

    const graph = this._graphElement;
    if (graph) {
      // Capture phase so this runs before cytoscape's own wheel listener.
      graph.addEventListener('wheel', this._onWheel, {
        capture: true,
        passive: false,
      });
    }
    window.addEventListener('scroll', this._onScroll);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._handleResize());
      this._resizeObserver.observe(this);
    }
    this._handleResize();
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this._resizeObserver) {
      this._resizeObserver.observe(this);
    }
    if (this.hasUpdated && this._graphElement) {
      window.addEventListener('scroll', this._onScroll);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    }
    if (this._resizeTimer !== undefined) {
      window.clearTimeout(this._resizeTimer);
      this._resizeTimer = undefined;
    }
    window.removeEventListener('scroll', this._onScroll);
  }

  protected updated(changedValues: PropertyValues): void {
    super.updated(changedValues);
    if (!this.cy) return;

    if (changedValues.has('options')) {
      const style = this.options?.style;
      if (style) {
        const styleJson = JSON.stringify(style);
        if (styleJson !== this._lastStyleJson) {
          this._lastStyleJson = styleJson;
          this.cy.style().fromJson(style).update();
        }
      }
    }

    if (changedValues.has('elements')) {
      this._applyElements(this.elements || []);
    }

    if (
      changedValues.has('layoutName') ||
      changedValues.has('centerNode') ||
      changedValues.has('direction') ||
      changedValues.has('layoutOptions')
    ) {
      const layoutKey = this._layoutKey();
      if (layoutKey !== this._lastLayoutKey) {
        this._lastLayoutKey = layoutKey;
        this._runLayout(true);
      }
    }
  }

  render() {
    return html`<div id="graph"></div>`;
  }

  static get styles(): CSSResultGroup {
    return css`
      :host {
        position: relative;
        display: block;
      }
      #graph {
        position: absolute;
        top: 0;
        right: 0;
        bottom: 0;
        left: 0;
      }
    `;
  }
}

try {
  customElements.define('cytoscape-network', CytoscapeNetwork);
} catch {}

class CytoscapeCardEditor extends LitElement {
  @property({ attribute: false }) public hass?;

  @state() private _config?: CytoscapeCardConfig;

  public setConfig(config: CytoscapeCardConfig): void {
    this._config = config;
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const data = {
      style: [],
      layout: 'star',
      ...this._config,
    };

    return html`
      <ha-form
        .hass=${this.hass}
        .data=${data}
        .schema=${[
          {
            name: 'entity',
            selector: {
              entity: {
                domain: ['sensor'],
              },
            },
          },
          {
            name: 'layout',
            selector: {
              select: {
                options: [
                  { value: 'star', label: 'Star (Main Router Centered)' },
                  { value: 'dagre', label: 'Dagre (Tree)' },
                  { value: 'concentric', label: 'Concentric' },
                  { value: 'breadthfirst', label: 'Breadthfirst Circle' },
                  { value: 'cose-bilkent', label: 'CoSE-Bilkent Force' },
                  { value: 'cola', label: 'Cola Force' },
                  { value: 'circle', label: 'Circle' },
                ],
              },
            },
          },
          {
            name: 'center_node',
            selector: {
              text: {},
            },
          },
          {
            name: 'direction',
            selector: {
              select: {
                options: [
                  { value: 'horizontal', label: 'Horizontal' },
                  { value: 'vertical', label: 'Vertical' },
                ],
              },
            },
          },
          {
            name: 'style',
            selector: {
              object: {},
            },
          },
        ]}
        @value-changed=${this._valueChanged}></ha-form>
    `;
  }

  private _valueChanged(ev: CustomEvent): void {
    const config = ev.detail.value;
    const event = new Event('config-changed', {
      bubbles: true,
      composed: true,
    });
    // @ts-ignore
    event.detail = { config: config };
    this.dispatchEvent(event);
  }
}
try {
  customElements.define('cytoscape-card-editor', CytoscapeCardEditor);
} catch {}

class CytoscapeCard extends LitElement {
  public static async getConfigForm() {
    return document.createElement('cytoscape-card-editor');
  }

  public static getStubConfig(
    hass,
    entities: string[],
    entitiesFallback: string[]
  ): CytoscapeCardConfig {
    return {
      type: 'cytoscape-card',
      entity: '',
      style: [],
      layout: 'star',
      direction: 'vertical',
    };
  }

  @property({ attribute: false }) public hass?;
  @state() private _config?: CytoscapeCardConfig;

  private _lastElementsRaw?: string;
  private _hadStateObj = false;
  private _cachedElements: any[] = [];
  private _lastStyleKey?: string;
  private _cachedOptions: any = { style: [] };
  private _lastLayoutOptsKey?: string;
  private _cachedLayoutOpts: Record<string, any> = {};

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('_config') || !changedProps.has('hass')) {
      return true;
    }
    const stateObj = this.hass?.states?.[this._config?.entity || ''];
    const hasState = Boolean(stateObj);
    if (hasState !== this._hadStateObj) {
      return true;
    }
    return stateObj?.attributes?.elements !== this._lastElementsRaw;
  }

  private _resolveCssVars(style: any): any {
    if (!style) return style;
    const regex = /var\(--([a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\)/g;
    const hostStyle = window.getComputedStyle(this);
    const parentStyle = this.parentElement
      ? window.getComputedStyle(this.parentElement)
      : null;
    const rootStyle = window.getComputedStyle(document.documentElement);

    return JSON.parse(
      JSON.stringify(style).replace(regex, (match, name, fallback) => {
        const val =
          hostStyle.getPropertyValue(`--${name}`).trim() ||
          parentStyle?.getPropertyValue(`--${name}`).trim() ||
          rootStyle.getPropertyValue(`--${name}`).trim();
        if (val) return val;
        if (fallback) return fallback.trim();
        return match;
      })
    );
  }

  render() {
    if (!this._config || !this.hass) {
      return nothing;
    }

    const stateObj = this.hass.states[this._config.entity || ''];
    this._hadStateObj = Boolean(stateObj);

    if (!stateObj) {
      return html`
        <hui-warning> Entity not found: ${this._config.entity} </hui-warning>
      `;
    }

    const rawElements = stateObj.attributes.elements;
    if (rawElements !== this._lastElementsRaw) {
      this._lastElementsRaw = rawElements;
      try {
        this._cachedElements = JSON.parse(rawElements);
      } catch {
        this._cachedElements = [];
      }
    }

    const resolvedStyle = this._resolveCssVars(this._config.style);
    const styleKey = JSON.stringify(resolvedStyle || []);
    if (styleKey !== this._lastStyleKey) {
      this._lastStyleKey = styleKey;
      this._cachedOptions = { style: resolvedStyle };
    }

    const layoutOptsKey = JSON.stringify(this._config.layout_options || {});
    if (layoutOptsKey !== this._lastLayoutOptsKey) {
      this._lastLayoutOptsKey = layoutOptsKey;
      this._cachedLayoutOpts = this._config.layout_options || {};
    }

    const layoutName: LayoutName =
      this._config.layout ??
      (this._config.direction ? 'dagre' : 'star');

    return html`
      <ha-card>
        <cytoscape-network
          .elements=${this._cachedElements}
          .options=${this._cachedOptions}
          .layoutName=${layoutName}
          .centerNode=${this._config.center_node || ''}
          .direction=${this._config.direction || 'vertical'}
          .layoutOptions=${this._cachedLayoutOpts}></cytoscape-network>
      </ha-card>
    `;
  }

  setConfig(config: CytoscapeCardConfig) {
    if (!config.entity) {
      throw new Error('You need to define an entity');
    }
    this._config = config;
  }

  getCardSize() {
    return 6;
  }
  getGridOptions() {
    return {
      rows: 6,
      columns: 6,
      min_rows: 3,
      min_columns: 3,
    };
  }

  disconnectedCallback() {}

  static get styles(): CSSResultGroup {
    return css`
      :host,
      ha-card,
      cytoscape-network {
        display: block;
        width: 100%;
        height: 100%;
        min-height: 300px;
      }
    `;
  }
}

declare global {
  interface Window {
    customCards: any[];
  }
}

try {
  customElements.define('cytoscape-card', CytoscapeCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: 'cytoscape-card',
    name: 'Cytoscape Card',
    documentationURL: 'https://github.com/JosephAbbey/ha_cytoscape-card',
  });
} catch {}

export { CytoscapeCard };
