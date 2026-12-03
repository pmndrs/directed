/**
 * A directed graph over integer nodes, stored in flat typed arrays and reused
 * across solves. Edges are appended to an edge list, then packed into
 * compressed rows and sorted with Kahn's algorithm. Once the buffers have grown
 * to fit, a solve allocates nothing.
 */
export class FlatGraph {
  #nodeCount = 0;
  #edgeCount = 0;
  #edgeFrom = new Int32Array(64);
  #edgeTo = new Int32Array(64);
  #targets = new Int32Array(64);
  #offsets = new Int32Array(65);
  #inDegree = new Int32Array(64);
  #order = new Int32Array(64);
  #ready = new Int32Array(64);
  #readyBits = new Int32Array(3);

  /** How many nodes the buffers hold before they grow. */
  get capacity(): number {
    return this.#order.length;
  }

  get edgeCount(): number {
    return this.#edgeCount;
  }

  /**
   * The nodes in sorted order. After a sort that placed every node, the first
   * `nodeCount` entries. It is overwritten by the next sort.
   */
  get order(): Int32Array {
    return this.#order;
  }

  edgeFrom(index: number): number {
    return this.#edgeFrom[index];
  }

  edgeTo(index: number): number {
    return this.#edgeTo[index];
  }

  /** Clears all edges and sizes the graph to hold nodes `0` to `nodeCount - 1`. */
  reset(nodeCount: number): void {
    this.#nodeCount = nodeCount;
    this.#edgeCount = 0;

    if (nodeCount > this.#order.length) {
      const capacity = grow(this.#order.length, nodeCount);

      this.#order = new Int32Array(capacity);
      this.#ready = new Int32Array(capacity);
      this.#readyBits = new Int32Array((capacity >> 5) + 1);
      this.#inDegree = new Int32Array(capacity);
      this.#offsets = new Int32Array(capacity + 1);
    }
  }

  addEdge(from: number, to: number): void {
    const index = this.#edgeCount++;

    if (index === this.#edgeFrom.length) {
      const capacity = grow(index, index + 1);

      this.#edgeFrom = resize(this.#edgeFrom, capacity);
      this.#edgeTo = resize(this.#edgeTo, capacity);
    }

    this.#edgeFrom[index] = from;
    this.#edgeTo[index] = to;
  }

  /**
   * Sorts the nodes so every edge points forward. Nodes below `firstRanked`
   * are markers, taken the moment they are ready so they never hold a place.
   * The rest wait until ready, then the highest priority goes next and ties go
   * to the lowest node. Returns how many nodes were placed, which falls short
   * of `nodeCount` when there is a cycle. The nodes on a cycle, and those
   * after it, are never placed.
   */
  sort(firstRanked = 0, priorities?: Int32Array): number {
    const nodeCount = this.#nodeCount;
    const edgeCount = this.#edgeCount;
    const edgeFrom = this.#edgeFrom;
    const edgeTo = this.#edgeTo;
    const offsets = this.#offsets;
    const inDegree = this.#inDegree;
    const order = this.#order;
    const ready = this.#ready;

    if (edgeCount > this.#targets.length) {
      this.#targets = new Int32Array(grow(this.#targets.length, edgeCount));
    }

    const targets = this.#targets;

    offsets.fill(0, 0, nodeCount + 1);
    inDegree.fill(0, 0, nodeCount);

    // Count each node's out edges one slot ahead, so a prefix sum turns the
    // counts into the start of each node's row.
    for (let i = 0; i < edgeCount; i++) {
      offsets[edgeFrom[i] + 1]++;
      inDegree[edgeTo[i]]++;
    }

    for (let i = 0; i < nodeCount; i++) {
      offsets[i + 1] += offsets[i];
    }

    // The order buffer is free until the sort starts, so it serves as the
    // write cursor for each row. Rows fill in insertion order.
    order.set(offsets.subarray(0, nodeCount));

    for (let i = 0; i < edgeCount; i++) {
      targets[order[edgeFrom[i]]++] = edgeTo[i];
    }

    // Ready markers are stacked at the front of the ready buffer. Ready ranked
    // nodes wait in a bitset when every priority is equal, so the lowest set
    // bit goes next, or else in a heap at the back of the ready buffer. The
    // stack and heap never meet, since together they hold each node once.
    const bits = this.#readyBits;
    const byIndex = priorities === undefined;
    const back = ready.length - 1;
    let markers = 0;
    let waiting = 0;
    let lowWord = 0;
    let sorted = 0;

    if (byIndex) {
      bits.fill(0, 0, (nodeCount >> 5) + 1);
    }

    for (let node = 0; node < nodeCount; node++) {
      if (inDegree[node] !== 0) {
        continue;
      }

      if (node < firstRanked) {
        ready[markers++] = node;
      } else if (byIndex) {
        bits[node >> 5] |= 1 << (node & 31);
        waiting++;
      } else {
        push(ready, back, waiting++, node, priorities);
      }
    }

    while (markers > 0 || waiting > 0) {
      let node: number;

      if (markers > 0) {
        node = ready[--markers];
      } else if (byIndex) {
        let word = bits[lowWord];

        while (word === 0) {
          word = bits[++lowWord];
        }

        const bit = word & -word;

        bits[lowWord] = word ^ bit;
        node = (lowWord << 5) + 31 - Math.clz32(bit);
        waiting--;
      } else {
        node = ready[back];
        ready[back] = ready[back - --waiting];
        siftDown(ready, back, waiting, priorities);
      }

      order[sorted++] = node;

      const end = offsets[node + 1];

      for (let i = offsets[node]; i < end; i++) {
        const target = targets[i];

        if (--inDegree[target] !== 0) {
          continue;
        }

        if (target < firstRanked) {
          ready[markers++] = target;
        } else if (byIndex) {
          const word = target >> 5;

          bits[word] |= 1 << (target & 31);
          waiting++;

          if (word < lowWord) {
            lowWord = word;
          }
        } else {
          push(ready, back, waiting++, target, priorities);
        }
      }
    }

    return sorted;
  }
}

// A binary heap stored backwards from `back`, so slot `i` lives at
// `heap[back - i]`. The root is the node that goes next.

function goesFirst(a: number, b: number, priorities: Int32Array): boolean {
  const difference = priorities[a] - priorities[b];

  return difference === 0 ? a < b : difference > 0;
}

function push(
  heap: Int32Array,
  back: number,
  size: number,
  node: number,
  priorities: Int32Array
): void {
  let slot = size;

  while (slot > 0) {
    const parent = (slot - 1) >> 1;
    const above = heap[back - parent];

    if (!goesFirst(node, above, priorities)) {
      break;
    }

    heap[back - slot] = above;
    slot = parent;
  }

  heap[back - slot] = node;
}

function siftDown(heap: Int32Array, back: number, size: number, priorities: Int32Array): void {
  if (size === 0) {
    return;
  }

  const node = heap[back];
  let slot = 0;

  while (true) {
    const left = 2 * slot + 1;

    if (left >= size) {
      break;
    }

    const right = left + 1;
    let child = left;

    if (right < size && goesFirst(heap[back - right], heap[back - left], priorities)) {
      child = right;
    }

    if (!goesFirst(heap[back - child], node, priorities)) {
      break;
    }

    heap[back - slot] = heap[back - child];
    slot = child;
  }

  heap[back - slot] = node;
}

function grow(capacity: number, required: number): number {
  let next = Math.max(capacity, 64);

  while (next < required) {
    next *= 2;
  }

  return next;
}

function resize(source: Int32Array<ArrayBuffer>, capacity: number): Int32Array<ArrayBuffer> {
  const target = new Int32Array(capacity);

  target.set(source);
  return target;
}
