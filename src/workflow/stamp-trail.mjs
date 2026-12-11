// 转签只改展签的内部印记（stamp），呈现面与内容不变。
// 本登记独立于 DOM 协调，按展签串起每次转签的前后印记、来稿批次与基版关系，
// 使连续转签也能沿链追查，并为签样回执提供沿革。
export function stampTransitions(before, after) {
  const previous = new Map()
  for (const lane of before.lanes) {
    for (const card of lane.cards) previous.set(card.id, card)
  }
  const transitions = []
  for (const lane of after.lanes) {
    for (const card of lane.cards) {
      const earlier = previous.get(card.id)
      if (earlier && earlier.stamp !== card.stamp) {
        transitions.push({
          id: card.id,
          title: card.title,
          stampBefore: earlier.stamp,
          stampAfter: card.stamp
        })
      }
    }
  }
  return transitions
}

export class StampTrail {
  constructor() {
    this.events = []
  }

  // 在一份来稿提交完成后登记；只记录真正发生印记更替的展签。
  record(batch, before, after, channel) {
    const logged = []
    for (const change of stampTransitions(before, after)) {
      const event = {
        sequence: this.events.length + 1,
        id: change.id,
        title: change.title,
        stampBefore: change.stampBefore,
        stampAfter: change.stampAfter,
        revisionBefore: before.revision,
        revisionAfter: after.revision,
        batch: batch.id,
        batchTitle: batch.title,
        // 来稿声明的基版；未声明时以提交时的实际校样版本为准。
        base: batch.base ?? before.revision,
        channel,
        at: new Date().toISOString()
      }
      this.events.push(event)
      logged.push(event)
    }
    return logged
  }

  // 按展签汇总成可追查的沿革链，连续转签按发生顺序排列。
  lineage() {
    const chains = new Map()
    for (const event of this.events) {
      if (!chains.has(event.id)) {
        chains.set(event.id, {
          id: event.id,
          title: event.title,
          openingStamp: event.stampBefore,
          currentStamp: event.stampAfter,
          transfers: []
        })
      }
      const chain = chains.get(event.id)
      chain.currentStamp = event.stampAfter
      chain.transfers.push({
        sequence: event.sequence,
        stampBefore: event.stampBefore,
        stampAfter: event.stampAfter,
        revisionBefore: event.revisionBefore,
        revisionAfter: event.revisionAfter,
        batch: event.batch,
        batchTitle: event.batchTitle,
        base: event.base,
        channel: event.channel,
        at: event.at
      })
    }
    return Array.from(chains.values())
  }

  reset() {
    this.events = []
  }
}
