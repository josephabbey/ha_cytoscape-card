interface StarNodeInfo {
  node: any;
  children: StarNodeInfo[];
  leafWeight: number;
  sectorWeight: number;
  category: 'wan' | 'ethernet' | 'satellite' | 'border_router' | 'wifi';
}

function getNodeCategory(
  node: any,
  centerId: string
): StarNodeInfo['category'] {
  if (node.hasClass('WAN') || node.id() === 'WAN') return 'wan';
  if (node.hasClass('Satellite')) return 'satellite';
  if (node.hasClass('ThreadBorderRouter')) return 'border_router';
  if (node.hasClass('EthernetClient') || node.hasClass('WiredClient')) {
    return 'ethernet';
  }
  const edges = node.connectedEdges();
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    const src = edge.source().id();
    const tgt = edge.target().id();
    if (
      (src === centerId && tgt === node.id()) ||
      (tgt === centerId && src === node.id())
    ) {
      if (edge.hasClass('Ethernet') || edge.hasClass('Wired')) {
        return 'ethernet';
      }
    }
  }
  return 'wifi';
}

function findCenterNode(cy: any, explicitCenterId?: string): any | null {
  const nonParentNodes = cy.nodes().filter((n: any) => !n.isParent());
  if (nonParentNodes.length === 0) return null;

  if (explicitCenterId) {
    const explicit = cy.getElementById(explicitCenterId);
    if (explicit && explicit.length > 0 && !explicit.isParent()) {
      return explicit[0];
    }
  }

  const mainRouter = nonParentNodes.filter('.MainRouter');
  if (mainRouter.length > 0) return mainRouter[0];

  const primaryRouter = nonParentNodes.filter(
    (n: any) =>
      n.hasClass('Router') &&
      !n.hasClass('Satellite') &&
      !n.hasClass('ThreadBorderRouter')
  );
  if (primaryRouter.length > 0) return primaryRouter[0];

  let best = nonParentNodes[0];
  let bestDeg = -1;
  for (let i = 0; i < nonParentNodes.length; i++) {
    const n = nonParentNodes[i];
    const deg = n.degree(false);
    if (deg > bestDeg) {
      bestDeg = deg;
      best = n;
    }
  }
  return best;
}

export function computeStarPositions(
  cy: any,
  centerNodeId?: string,
  layoutOpts: Record<string, any> = {}
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const centerNode = findCenterNode(cy, centerNodeId);
  if (!centerNode) return positions;

  const centerId = centerNode.id();
  positions.set(centerId, { x: 0, y: 0 });

  const nonParentNodes = cy.nodes().filter((n: any) => !n.isParent());
  const visited = new Set<string>([centerId]);

  const rootInfo: StarNodeInfo = {
    node: centerNode,
    children: [],
    leafWeight: 0,
    sectorWeight: 0,
    category: 'wifi',
  };

  // Build BFS spanning tree from centerNode
  const queue: StarNodeInfo[] = [rootInfo];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentId = current.node.id();
    const edges = current.node.connectedEdges();
    const neighbors: any[] = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const src = e.source();
      const tgt = e.target();
      const other = src.id() === currentId ? tgt : src;
      if (!other || other.isParent()) continue;
      if (!visited.has(other.id())) {
        visited.add(other.id());
        neighbors.push(other);
      }
    }
    neighbors.sort((a, b) =>
      String(a.data('label') || a.id()).localeCompare(
        String(b.data('label') || b.id())
      )
    );
    for (const nb of neighbors) {
      const childInfo: StarNodeInfo = {
        node: nb,
        children: [],
        leafWeight: 1,
        sectorWeight: 1,
        category: getNodeCategory(nb, centerId),
      };
      current.children.push(childInfo);
      queue.push(childInfo);
    }
  }

  // Order Ring-1 children around the star:
  // WAN at 12 o'clock, Ethernet clients grouped, hubs (Satellites & Border Routers)
  // interspersed evenly among Wi-Fi clients so every hub has open outer space.
  const wanItems = rootInfo.children.filter((c) => c.category === 'wan');
  const ethItems = rootInfo.children.filter((c) => c.category === 'ethernet');
  const hubItems = rootInfo.children.filter(
    (c) =>
      c.category === 'satellite' ||
      c.category === 'border_router' ||
      (c.category === 'wifi' && c.children.length > 0)
  );
  const wifiLeaves = rootInfo.children.filter(
    (c) => c.category === 'wifi' && c.children.length === 0
  );

  const orderedRing1: StarNodeInfo[] = [...wanItems, ...ethItems];
  if (hubItems.length === 0) {
    orderedRing1.push(...wifiLeaves);
  } else {
    const chunkCount = hubItems.length + 1;
    const baseChunk = Math.floor(wifiLeaves.length / chunkCount);
    const remainder = wifiLeaves.length % chunkCount;
    let offset = 0;
    for (let i = 0; i < hubItems.length; i++) {
      const size = baseChunk + (i < remainder ? 1 : 0);
      if (i > 0 && size > 0) {
        orderedRing1.push(...wifiLeaves.slice(offset, offset + size));
        offset += size;
      } else if (i === 0 && ethItems.length === 0 && size > 0) {
        orderedRing1.push(...wifiLeaves.slice(offset, offset + size));
        offset += size;
      }
      orderedRing1.push(hubItems[i]);
    }
    if (offset < wifiLeaves.length) {
      orderedRing1.push(...wifiLeaves.slice(offset));
    }
  }
  rootInfo.children = orderedRing1;

  // Compute leaf weights & sector weights bottom-up
  function computeWeights(info: StarNodeInfo): void {
    if (info.children.length === 0) {
      info.leafWeight = 1;
      info.sectorWeight = info.category === 'wan' ? 2.2 : 1.0;
      return;
    }
    let sumLeaves = 0;
    for (const c of info.children) {
      computeWeights(c);
      sumLeaves += c.leafWeight;
    }
    info.leafWeight = sumLeaves;
    info.sectorWeight = Math.max(1.85, sumLeaves * 1.15 + 0.65);
  }
  for (const child of rootInfo.children) {
    computeWeights(child);
  }

  const totalWeight = rootInfo.children.reduce(
    (acc, c) => acc + c.sectorWeight,
    0
  );
  const scale = Math.max(1, totalWeight / 23);
  const rInner = Number(layoutOpts.innerRadius ?? 250) * scale;
  const rHub = Number(layoutOpts.hubRadius ?? 275) * scale;
  const rOuter = Number(layoutOpts.outerRadius ?? 400) * scale;
  const ringStep = Number(layoutOpts.ringStep ?? 205) * scale;

  const w = typeof cy.width === 'function' ? cy.width() : 0;
  const h = typeof cy.height === 'function' ? cy.height() : 0;
  const aspect = w > 0 && h > 0 ? w / h : 1.6;
  const xScale = Number(
    layoutOpts.xScale ?? Math.min(1.32, Math.max(1.0, aspect * 0.58))
  );

  const staggerRing1 = rootInfo.children.length > 10;

  let startAngle = -Math.PI / 2;
  if (wanItems.length > 0 && totalWeight > 0) {
    const wanFraction = wanItems[0].sectorWeight / totalWeight;
    startAngle = -Math.PI / 2 - wanFraction * Math.PI;
  }

  function placeSubtree(
    info: StarNodeInfo,
    theta0: number,
    theta1: number,
    depth: number,
    parentRadius: number
  ): void {
    const children = info.children;
    if (children.length === 0) return;

    const span = theta1 - theta0;
    const pad = Math.min(0.05, span * 0.1);
    const usableStart = theta0 + pad;
    const usableSpan = Math.max(0.1, span - 2 * pad);
    const subTotal = children.reduce((acc, c) => acc + c.sectorWeight, 0);

    let cursor = usableStart;
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      const frac = subTotal > 0 ? c.sectorWeight / subTotal : 1 / children.length;
      const c0 = cursor;
      const c1 = cursor + usableSpan * frac;
      cursor = c1;
      const theta = (c0 + c1) / 2;

      let r = parentRadius + ringStep;
      if (children.length > 4 && c.children.length === 0 && i % 2 === 1) {
        r += 90 * scale;
      }
      positions.set(c.node.id(), {
        x: xScale * r * Math.cos(theta),
        y: r * Math.sin(theta),
      });
      placeSubtree(c, c0, c1, depth + 1, r);
    }
  }

  let cursorAngle = startAngle;
  let leafStaggerIdx = 1;
  for (const child of rootInfo.children) {
    const frac = totalWeight > 0 ? child.sectorWeight / totalWeight : 1;
    const t0 = cursorAngle;
    const t1 = cursorAngle + 2 * Math.PI * frac;
    cursorAngle = t1;
    const theta = (t0 + t1) / 2;

    let r: number;
    if (child.category === 'wan') {
      r = rInner * 0.85;
      leafStaggerIdx = 1;
    } else if (
      child.children.length > 0 ||
      child.category === 'satellite' ||
      child.category === 'border_router'
    ) {
      r = rHub;
      leafStaggerIdx = 1;
    } else {
      r = staggerRing1 && leafStaggerIdx % 2 === 1 ? rOuter : rInner;
      leafStaggerIdx++;
    }

    positions.set(child.node.id(), {
      x: xScale * r * Math.cos(theta),
      y: r * Math.sin(theta),
    });

    if (child.children.length > 0) {
      placeSubtree(child, t0, t1, 2, r);
    }
  }

  const disconnected: any[] = [];
  for (let i = 0; i < nonParentNodes.length; i++) {
    const n = nonParentNodes[i];
    if (!positions.has(n.id())) {
      disconnected.push(n);
    }
  }
  if (disconnected.length > 0) {
    const rDisc = rOuter + ringStep + 60;
    for (let i = 0; i < disconnected.length; i++) {
      const theta = (2 * Math.PI * i) / disconnected.length;
      positions.set(disconnected[i].id(), {
        x: xScale * rDisc * Math.cos(theta),
        y: rDisc * Math.sin(theta),
      });
    }
  }

  return positions;
}
