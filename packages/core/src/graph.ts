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
  #queue = new Int32Array(64);

  /** Clears all edges and sizes the graph to hold nodes `0` to `nodeCount - 1`. */
  reset(nodeCount: number): void {
    this.#nodeCount = nodeCount;
    this.#edgeCount = 0;

    if (nodeCount > this.#queue.length) {
      const capacity = grow(this.#queue.length, nodeCount);

      this.#queue = new Int32Array(capacity);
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
   * Sorts the nodes so every edge points forward. Ties keep node order and are
   * broken first in, first out. Returns a buffer whose first `nodeCount`
   * entries are the sorted nodes. It is overwritten by the next solve.
   */
  sort(): Int32Array {
    const nodeCount = this.#nodeCount;
    const edgeCount = this.#edgeCount;
    const edgeFrom = this.#edgeFrom;
    const edgeTo = this.#edgeTo;
    const offsets = this.#offsets;
    const inDegree = this.#inDegree;
    const queue = this.#queue;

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

    // The queue is free until the sort starts, so it serves as the write
    // cursor for each row. Rows fill in insertion order.
    queue.set(offsets.subarray(0, nodeCount));

    for (let i = 0; i < edgeCount; i++) {
      targets[queue[edgeFrom[i]]++] = edgeTo[i];
    }

    let tail = 0;

    for (let node = 0; node < nodeCount; node++) {
      if (inDegree[node] === 0) {
        queue[tail++] = node;
      }
    }

    for (let head = 0; head < tail; head++) {
      const node = queue[head];
      const end = offsets[node + 1];

      for (let i = offsets[node]; i < end; i++) {
        const target = targets[i];

        if (--inDegree[target] === 0) {
          queue[tail++] = target;
        }
      }
    }

    if (tail !== nodeCount) {
      throw new Error(
        'Graph contains a cycle! Please check all dependencies and ensure that there are no circular dependencies.'
      );
    }

    return queue;
  }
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
