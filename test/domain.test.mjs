import assert from 'node:assert/strict'
import test from 'node:test'
import { baseEdition, rapidRevisions, revisions } from '../samples/tidal.mjs'
import { findCard, printText, readEdition } from '../src/manuscript/edition.mjs'
import { editionDelta, prepareRevision, samePresentation } from '../src/manuscript/revision.mjs'
import { pressReceipt, reviewRoutes, transcription } from '../src/delivery/documents.mjs'
import { readerDifferences } from '../src/reader/controls.mjs'
import { compareReports } from '../src/measure/compare.mjs'
import { StampTrail, stampTransitions } from '../src/workflow/stamp-trail.mjs'

const opening = readEdition(baseEdition)
const byId = Object.fromEntries(revisions.map(batch => [batch.id, batch]))

test('opening manuscript validates and normalizes the intended set of lanes and tables', () => {
  assert.equal(opening.lanes.length, 3)
  assert.equal(opening.lanes.flatMap(lane => lane.cards).length, 12)
  assert.equal(findCard(opening, 'stations').card.table.rows.length, 5)
  assert.match(printText(findCard(opening, 'coordinates').card), /三号标尺/)
})

test('all independent incoming revisions can be prepared against the opening draft', () => {
  for (const batch of revisions) {
    const next = prepareRevision(opening, batch)
    assert.equal(next.revision, batch.id)
    assert.equal(next.id, opening.id)
  }
  assert.equal(opening.revision, 'opening')
  assert.equal(findCard(opening, 'mud-mark').lane.id, 'foreshore')
})

test('a chained receipt must have the indicated base', () => {
  assert.throws(() => prepareRevision(opening, rapidRevisions[1]), /基版/)
  const trial = prepareRevision(opening, rapidRevisions[0])
  const release = prepareRevision(trial, rapidRevisions[1])
  assert.equal(release.revision, 'copy-release')
  assert.equal(findCard(release, 'coordinates').card.tone, 'brass')
})

test('transfers, additions and removals are represented in the logical change inventory', () => {
  const moved = prepareRevision(opening, byId['move-plate'])
  const transfer = editionDelta(opening, moved).find(change => change.kind === 'transferred')
  assert.deepEqual([transfer.id, transfer.from, transfer.to], ['mud-mark', 'foreshore', 'crossings'])
  const swapped = prepareRevision(opening, byId['swap-plate'])
  const change = editionDelta(opening, swapped)
  assert.ok(change.some(value => value.kind === 'removed' && value.id === 'mud-mark'))
  assert.ok(change.some(value => value.kind === 'added' && value.id === 'sand-glint'))
})

test('revisions reject invalid order and duplicate manuscript identity', () => {
  const invalid = structuredClone(byId['lane-order'])
  invalid.ops[0].order[0] = invalid.ops[0].order[1]
  assert.throws(() => prepareRevision(opening, invalid), /重复/)
  const duplicate = structuredClone(opening)
  duplicate.lanes[1].cards[0].id = duplicate.lanes[0].cards[0].id
  assert.throws(() => readEdition(duplicate), /卡片 重复/)
})

test('review routing groups records and transcription emits quoted tabular cells', () => {
  const entries = [
    { id: 'first', title: '首件', lane: 'lane', laneTitle: '栏目', slot: 2, filedAt: 'opening' },
    { id: 'second', title: '次件', lane: 'lane', laneTitle: '栏目', slot: 4, filedAt: 'opening' }
  ]
  assert.deepEqual(reviewRoutes({ review: new Map(entries.map(item => [item.id, item])) })[0]
    .items.map(item => item.position), [3, 5])
  const draft = structuredClone(opening)
  findCard(draft, 'stations').card.table.rows[0].cells.note = '逗号,引号"'
  const extract = transcription(draft, 'stations')
  assert.equal(extract.rows[0][0], '站位')
  assert.match(extract.csv, /"逗号,引号"""/)
})

test('reader state differences separate native focus, note and table losses', () => {
  const before = {
    position: { card: 'stations', top: 30 },
    controls: { stations: { note: 'draft', read: false, rows: ['pier'], tableLeft: 90 } },
    focus: { id: 'stations', field: 'note', start: 0, end: 3 },
    selection: null
  }
  const after = structuredClone(before)
  after.controls.stations.note = ''
  after.controls.stations.tableLeft = 0
  after.focus.end = 0
  assert.deepEqual(readerDifferences(before, after), {
    draftLosses: ['stations'], readLosses: [], tableLosses: ['stations'], focusLost: true,
    selectionLost: false, anchorChanged: false, scrollDelta: 0
  })
})

test('comparison measures direct mutations and uses immediate write time as a tie-breaker', () => {
  const report = (mode, cost, writeMs) => ({
    mode,
    measurements: { mutations: { added: cost, removed: 0, attributes: 0, text: 0 }, writeMs }
  })
  assert.equal(compareReports(report('incremental', 2, 3), report('rebuild', 6, 1)).mode, 'incremental')
  assert.equal(compareReports(report('incremental', 2, 3), report('rebuild', 2, 1)).mode, 'rebuild')
})

test('a stamp-only restamp keeps the presentation identical while the logical delta marks the transfer', () => {
  const before = findCard(opening, 'mud-mark').card
  const restamped = prepareRevision(opening, byId['restamp'])
  const after = findCard(restamped, 'mud-mark').card
  assert.notEqual(before.stamp, after.stamp)
  assert.equal(samePresentation(before, after), true)
  const delta = editionDelta(opening, restamped)
  const entry = delta.find(change => change.id === 'mud-mark')
  assert.equal(entry.kind, 'restamped')
  assert.deepEqual([entry.stampBefore, entry.stampAfter], ['初校', '二校转签'])
  // 同栏同位且呈现面一致，不应再产生换位条目。
  assert.equal(delta.some(change => change.kind === 'shifted'), false)
})

test('the stamp trail chains consecutive restamps with old and new marks and the incoming base', () => {
  const trail = new StampTrail()
  const first = prepareRevision(opening, byId['restamp'])
  trail.record(byId['restamp'], opening, first, '手动来稿')
  const secondBatch = revisions.find(batch => batch.id === 'restamp-again')
  const second = prepareRevision(first, secondBatch)
  trail.record(secondBatch, first, second, '手动来稿')
  const [chain] = trail.lineage()
  assert.equal(chain.id, 'mud-mark')
  assert.deepEqual([chain.openingStamp, chain.currentStamp], ['初校', '三校转签'])
  assert.deepEqual(chain.transfers.map(item => [item.stampBefore, item.stampAfter]),
    [['初校', '二校转签'], ['二校转签', '三校转签']])
  assert.deepEqual(chain.transfers.map(item => [item.revisionBefore, item.revisionAfter]),
    [['opening', 'restamp'], ['restamp', 'restamp-again']])
  assert.equal(stampTransitions(opening, second).length, 1)
})

test('the press receipt explains restamped cards, manuscript relation and the signed edition', () => {
  const restamped = prepareRevision(opening, byId['restamp'])
  const trail = new StampTrail()
  trail.record(byId['restamp'], opening, restamped, '手动来稿')
  const report = {
    mode: 'incremental',
    from: 'opening',
    to: 'restamp',
    channel: '手动来稿',
    measurements: {
      mutations: { added: 0, removed: 0, records: 0 },
      marks: [0, 1, 2],
      movement: { extentDelta: 0 },
      firstMs: 1,
      writeMs: 0,
      afterLayout: { width: 1000 }
    },
    continuity: {
      changes: {
        draftLosses: [], readLosses: [], tableLosses: [],
        focusLost: false, selectionLost: false, anchorChanged: false
      }
    }
  }
  const approval = {
    passed: true,
    causes: [],
    revision: 'restamp',
    signoffs: [{
      id: 'mud-mark', title: '泥面印记', kind: 'specimen', stamp: '初校', revision: 'opening',
      accepted: true, current: '泥面印记', currentStamp: '二校转签', restampedAfterSign: true
    }]
  }
  const receipt = pressReceipt(restamped, report, approval, trail)
  assert.deepEqual(receipt.manuscriptRelation, {
    from: 'opening', to: 'restamp', channel: '手动来稿', mode: 'incremental'
  })
  const [line] = receipt.stampLineage
  assert.equal(line.currentStamp, '二校转签')
  assert.equal(line.transfers[0].batch, 'restamp')
  assert.equal(line.transfers[0].base, 'opening')
  assert.equal(receipt.approvals[0].restampedAfterSign, true)
  assert.equal(receipt.approvals[0].currentStamp, '二校转签')
})
