import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chromium, eventually } from './chromium.mjs'

// 每个用例各自启动一个 Chromium，串行运行以避免本机并发争抢。
describe('built workbench', { concurrency: 1 }, () => {
  test('exercises native input, mutation observation, layout, and normal delivery', {
    timeout: 45000
  }, async t => {
    const browser = await chromium({ output: true })
    t.after(() => browser.close())
    const page = await browser.open()
    const run = expression => page.evaluate(expression)
    t.diagnostic(browser.version.product)

    assert.deepEqual(await run(`[
      document.querySelectorAll('[data-lane]').length,
      document.querySelectorAll('[data-card]').length,
      new URL(location.href).hostname,
      typeof MutationObserver,
      document.querySelector('[data-frame]').clientHeight > 300
    ]`), [3, 12, '127.0.0.1', 'function', true])

    await run(`document.querySelector('[data-card="credits"] [data-note]').focus()`)
    await page.call('Input.insertText', { text: '核对材料出处' })
    await run(`document.querySelector('[data-revision="quote-copy"] [data-action="apply"]').click()`)
    await eventually(() => run(`document.querySelector('[data-current]').dataset.revisionId === 'quote-copy'
      && document.querySelector('[data-current]').dataset.busy === 'false'`))
    assert.equal(await run(`document.querySelector('[data-card="credits"] [data-note]').value`),
      '核对材料出处')
    assert.match(await run(`document.querySelector('[data-card="coordinates"] [data-copy]').textContent`),
      /四号标尺/)
    assert.equal(await run(`document.querySelector('[data-metric="records"] dd').textContent`), '1')

    await run(`document.querySelector('[data-action="verify-press"]').click()`)
    assert.match(await run(`document.querySelector('[data-result="approval"]').textContent`), /可交印/)
    await run(`document.querySelector('[data-action="reset"]').click()
      document.querySelector('[data-field="mode"]').value = 'rebuild'
      document.querySelector('[data-revision="quote-copy"] [data-action="apply"]').click()`)
    await eventually(() => run(`document.querySelector('[data-current]').dataset.revisionId === 'quote-copy'
      && document.querySelector('[data-current]').dataset.busy === 'false'`))
    assert.equal(await run(`document.querySelector('[data-metric="added"] dd').textContent`), '4')
    assert.match(await run(`document.querySelector('[data-pane="report"]').textContent`), /整页重建/)
    assert.equal(await run(`document.querySelector('[data-card="credits"] [data-note]').value`), '')
  })

  test('a stamp-only restamp keeps the original node and controls with zero node churn, and the receipt traces it', {
    timeout: 45000
  }, async t => {
    const browser = await chromium({ output: true })
    t.after(() => browser.close())
    const page = await browser.open()
    const run = expression => page.evaluate(expression)

    // 在泥面印记上留下旁注、勾选已读并签核，再应用只改内部印记的转签修订。
    await run(`document.querySelector('[data-card="mud-mark"] [data-note]').focus()`)
    await page.call('Input.insertText', { text: '转签前的旁注' })
    await run(`document.querySelector('[data-card="mud-mark"] [data-read]').click()
      document.querySelector('[data-card="mud-mark"] [data-action="approve-card"]').click()
      document.querySelector('[data-card="mud-mark"]').dataset.probe = 'same-node'`)
    await run(`document.querySelector('[data-revision="restamp"] [data-action="apply"]').click()`)
    await eventually(() => run(`document.querySelector('[data-current]').dataset.revisionId === 'restamp'
      && document.querySelector('[data-current]').dataset.busy === 'false'`))

    // 呈现面无变化：同一 DOM 节点保留（探针属性仍在），旁注与已读控件仍在使用。
    assert.equal(
      await run(`document.querySelector('[data-card="mud-mark"]').dataset.probe`),
      'same-node'
    )
    assert.equal(
      await run(`document.querySelector('[data-card="mud-mark"] [data-note]').value`),
      '转签前的旁注'
    )
    assert.equal(await run(`document.querySelector('[data-card="mud-mark"] [data-read]').checked`), true)
    assert.deepEqual(await run(`[
      document.querySelector('[data-metric="added"] dd').textContent,
      document.querySelector('[data-metric="removed"] dd').textContent,
      document.querySelector('[data-metric="records"] dd').textContent
    ]`), ['0', '0', '0'])

    // 连续第二次转签：节点仍保留，沿革链应记录两跳。
    await run(`document.querySelector('[data-revision="restamp-again"] [data-action="apply"]').click()`)
    await eventually(() => run(`document.querySelector('[data-current]').dataset.revisionId === 'restamp-again'
      && document.querySelector('[data-current]').dataset.busy === 'false'`))
    assert.equal(
      await run(`document.querySelector('[data-card="mud-mark"] [data-note]').value`),
      '转签前的旁注'
    )

    // 交付变更单把该展签标为转签并给出新旧印记。
    await run(`document.querySelector('[data-action="change-slip"]').click()`)
    assert.match(await run(`document.querySelector('[data-change="mud-mark"]').textContent`),
      /转签 · 泥面印记 · 二校转签 → 三校转签/)

    // 签核检查显示签核对应版本与签后转签状态。
    await run(`document.querySelector('[data-action="verify-press"]').click()`)
    const approval = await run(`document.querySelector('[data-signoff="mud-mark"]').textContent`)
    assert.match(approval, /签核于 opening/)
    assert.match(approval, /印记 初校 → 当前 三校转签/)

    // 拦截下载的签样回执，直接核对 JSON 中的来稿关系与连续转签链。
    await run(`window.__receiptUrl = null;
      window.__anchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download && this.download.startsWith('签样-')) window.__receiptUrl = this.href;
      };
      document.querySelector('[data-action="receipt"]').click()`)
    const receipt = await run(`(async () => {
      const blob = await fetch(window.__receiptUrl).then(response => response.blob());
      return JSON.parse(await blob.text());
    })()`)
    assert.equal(receipt.edition, 'restamp-again')
    assert.deepEqual(receipt.manuscriptRelation, {
      from: 'restamp', to: 'restamp-again', channel: '手动来稿', mode: 'incremental'
    })
    const [line] = receipt.stampLineage
    assert.equal(line.id, 'mud-mark')
    assert.deepEqual([line.openingStamp, line.currentStamp], ['初校', '三校转签'])
    assert.deepEqual(line.transfers.map(item => [item.stampBefore, item.stampAfter]),
      [['初校', '二校转签'], ['二校转签', '三校转签']])
    assert.deepEqual(line.transfers.map(item => item.base), ['opening', 'restamp'])
    assert.equal(receipt.approvals[0].revision, 'opening')
    assert.equal(receipt.approvals[0].restampedAfterSign, true)
  })
})
