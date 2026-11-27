import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const origin = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--no-sandbox'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const requests = []
  let failCopy = false
  const bottleCode = (zone, index) => index === 0 ? (zone === 'BAD' ? '005220980450' : '005220980451') : `${zone}-${String(index + 1).padStart(4, '0')}`
  const records = ['BAD', 'SCRAP'].flatMap((zone, zoneIndex) => Array.from({ length: 125 }, (_, index) => ({
    id: zoneIndex * 1000 + index + 1, body_code: bottleCode(zone, index),
    zone: index === 119 ? 'OUTBOUND' : zone, outbound_origin_zone: index === 119 ? zone : null,
    source_id: index < 120 ? 1 : 2, coding_customer_id: 2, spec_id: 1,
    coding_date: '2026-10-09', manufacture_date: '2022-09-01', manufacturer: '虚构厂家',
    returned_to_customer: true, inspection_document_status: 'UNINSPECTED',
    inspection_note: '第一行\n第二行', coded_by_name: '测试员',
  })))
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = new URL(request.url())
    const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (url.pathname === '/api/auth/me') respond({ id: 1, username: 'quality', name: '质量查看员', is_active: true, is_superadmin: true, permissions: [] })
    else if (url.pathname === '/api/options') respond({ sources: [{ id: 1, name: '虚构供瓶甲单位' }, { id: 2, name: '虚构供瓶乙单位' }], specs: [{ id: 1, name: '15kg' }] })
    else if (url.pathname === '/api/bottles') {
      requests.push(url)
      if (failCopy && url.searchParams.get('page_size') === '100' && url.searchParams.get('page') === '2') { respond({ detail: '模拟复制查询失败' }, 500); return }
      const params = url.searchParams
      const matches = records.filter((record) => (record.zone === params.get('zone') || (params.get('include_outbound') === 'true' && record.zone === 'OUTBOUND' && record.outbound_origin_zone === params.get('zone')))
        && (!params.has('is_outbound') || (record.zone === 'OUTBOUND') === (params.get('is_outbound') === 'true'))
        && (!params.has('source_id') || record.source_id === Number(params.get('source_id')))
        && record.body_code.includes(params.get('body_code') || '')
        && (!params.has('date_from') || record.coding_date >= params.get('date_from'))
        && (!params.has('date_to') || record.coding_date <= params.get('date_to'))
        && (!params.has('returned_to_customer') || String(record.returned_to_customer) === params.get('returned_to_customer')))
      const size = Number(params.get('page_size'))
      const offset = (Number(params.get('page')) - 1) * size
      respond({ items: matches.slice(offset, offset + size), total: matches.length })
    } else if (url.pathname.startsWith('/api/')) respond({})
    else request.continue()
  })
  await page.goto(`${origin}/login`)
  await page.evaluate(() => localStorage.setItem('wms_token', 'quality-copy-test'))
  await page.goto(`${origin}/bottle-quality`, { waitUntil: 'networkidle0' })
  await page.evaluate(() => {
    window.copied = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => window.copied.push(text) } })
  })
  async function clickText(selector, text) {
    await page.waitForFunction((selector, text) => [...document.querySelectorAll(selector)].some((element) => element.textContent.trim() === text && element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden'), {}, selector, text)
    for (const element of await page.$$(selector)) {
      if ((await element.evaluate((item) => item.textContent.trim())) === text && await element.isVisible()) { await element.click(); return }
    }
    throw new Error(`找不到按钮：${text}`)
  }
  async function waitTotal(total) {
    await page.waitForFunction((value) => document.querySelector('.filter-total strong')?.textContent === String(value), {}, total)
  }
  assert.equal((await page.$$('.source-filter')).length, 0)
  for (const [tab, zone] of [['不良品库', 'BAD'], ['报废库', 'SCRAP']]) {
    const tabResponse = page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === '/api/bottles' && url.searchParams.get('zone') === zone && url.searchParams.get('page_size') === '20'
    })
    await clickText('.el-radio-button', tab)
    await tabResponse
    await waitTotal(125)
    await page.click('.source-filter .el-select')
    await clickText('.el-select-dropdown__item', '虚构供瓶甲单位')
    await waitTotal(120)
    assert.equal(requests.at(-1).searchParams.get('source_id'), '1')
    assert.equal(requests.at(-1).searchParams.get('coding_customer_id'), null)
    for (const [placeholder, value] of [['开始日期', '2026-10-01'], ['结束日期', '2026-10-09']]) {
      const selector = `.date-filter input[placeholder="${placeholder}"]`
      await page.click(selector, { clickCount: 3 })
      await page.type(selector, value)
      await page.keyboard.press('Tab')
    }
    await page.keyboard.press('Escape')
    const dateResponse = page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === '/api/bottles' && url.searchParams.get('date_from') === '2026-10-01' && url.searchParams.get('date_to') === '2026-10-09'
    })
    await clickText('.filter-actions button', '查询')
    await dateResponse
    await page.waitForSelector('.el-loading-mask', { hidden: true })
    await page.click('.table-pagination .btn-next')
    await page.waitForFunction(() => document.querySelector('.desktop-quality-table tbody')?.textContent.includes('0021'))
    const before = await page.evaluate(() => window.copied.length)
    await page.type('.code-filter input', 'UNAPPLIED')
    await clickText('.filter-actions button', '快捷复制')
    await page.waitForFunction((count) => window.copied.length === count + 1, {}, before)
    const text = await page.evaluate(() => window.copied.at(-1))
    assert.match(text, /客户（供瓶单位）：虚构供瓶甲单位/)
    assert.match(text, /时间区间（抄码日期）：2026-10-01 至 2026-10-09/)
    assert.match(text, /数量：120 只/)
    assert.ok(text.includes(bottleCode(zone, 0)) && text.includes(`${zone}-0120`))
    assert.ok(!text.includes(`${zone}-0121`))
    const bottleLines = text.split('\n\n')[1].split('\n')
    assert.equal(bottleLines.length, 120)
    assert.deepEqual(bottleLines, Array.from({ length: 120 }, (_, index) => bottleCode(zone, index)))
    assert.ok(!text.includes('规格：') && !text.includes('厂家：') && !text.includes('状态备注：'))
    assert.deepEqual(requests.filter((url) => url.searchParams.get('zone') === zone && url.searchParams.get('page_size') === '100').map((url) => url.searchParams.get('page')), ['1', '2'])
    assert.ok(requests.filter((url) => url.searchParams.get('zone') === zone && url.searchParams.get('page_size') === '100').every((url) => url.searchParams.get('date_from') === '2026-10-01' && url.searchParams.get('date_to') === '2026-10-09' && !url.searchParams.has('body_code')))
    await clickText('.filter-actions button', '重置')
    await waitTotal(125)
    assert.equal(requests.at(-1).searchParams.get('source_id'), null)
    await page.click('.outbound-filter .el-select')
    await clickText('.el-select-dropdown__item', '仅已出库')
    await waitTotal(1)
    assert.ok((await page.$eval('.desktop-quality-table', (table) => table.innerText)).includes('已出库'))
    assert.ok((await page.$eval('.desktop-quality-table', (table) => table.innerText)).includes('已出库，不可修改'))
    assert.equal((await page.$$('.desktop-quality-table tbody button')).length, 0)
    assert.equal(requests.at(-1).searchParams.get('is_outbound'), 'true')
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForFunction(() => !document.querySelector('.app-shell')?.getAnimations().length)
    assert.ok((await page.$eval('.mobile-quality-list', (list) => list.innerText)).includes('已出库，不可修改'))
    assert.equal((await page.$$('.mobile-record-actions button')).length, 0)
    await page.setViewport({ width: 1440, height: 1000 })
    await clickText('.filter-actions button', '重置')
    await waitTotal(125)
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    document.execCommand = (command) => { if (command !== 'copy') return false; window.copied.push(document.querySelector('textarea[readonly]').value); return true }
  })
  await clickText('.filter-actions button', '快捷复制')
  await page.waitForFunction(() => window.copied.at(-1)?.includes('数量：125 只'))
  assert.match(await page.evaluate(() => window.copied.at(-1)), /虚构供瓶甲单位、虚构供瓶乙单位/)
  failCopy = true
  const beforeFailure = await page.evaluate(() => window.copied.length)
  await clickText('.filter-actions button', '快捷复制')
  await page.waitForFunction(() => document.body.textContent.includes('模拟复制查询失败'))
  assert.equal(await page.evaluate(() => window.copied.length), beforeFailure)
  failCopy = false
  await page.type('.code-filter input', 'NOT-FOUND')
  await clickText('.filter-actions button', '查询')
  await waitTotal(0)
  assert.equal(await page.$eval('.filter-actions button:last-child', (button) => button.disabled), true)
  await clickText('.filter-actions button', '重置')
  await waitTotal(125)
  await page.setViewport({ width: 390, height: 844 })
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.getAnimations().length)
  assert.ok(await page.$eval('.filter-grid', (grid) => [...grid.querySelectorAll('button, .el-select')].every((element) => element.getBoundingClientRect().right <= innerWidth)))
  await clickText('.el-radio-button', '良品库')
  await waitTotal(0)
  assert.equal((await page.$$('.source-filter')).length, 0)
  assert.equal(requests.at(-1).searchParams.get('source_id'), null)
  assert.deepEqual(errors, [])
  console.log('质量库已出库历史、只读标记、供瓶单位筛选、跨页编号复制、HTTP 回退与手机布局验证通过')
} finally { await browser.close() }
