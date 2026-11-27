import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const origin = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let closing = 1048
  const updates = []
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = new URL(request.url())
    const respond = (data) => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
    if (request.method() === 'PUT') { updates.push(JSON.parse(request.postData())); respond({ changed: false }) }
    else if (url.pathname === '/api/auth/me') respond({ id: 1, username: 'tester', name: '测试员', is_superadmin: true, permissions: [] })
    else if (['/api/daily-inventory', '/api/monthly-inventory'].includes(url.pathname)) {
      const daily = url.pathname === '/api/daily-inventory'
      const key = url.searchParams.get(daily ? 'date_to' : 'month_to')
      const formula = { opening: 0, inbound: 4612, outbound: 3564, adjustment: closing - 1048, closing }
      const table = (metric, value) => ({ rows: [{ metric, category: 'PENDING', category_label: '待检/良品', category_first: true, category_rowspan: 1, spec_id: 1, spec_name: '15kg', values: { [key]: value }, summary: value, modified_months: [], ...(metric === 'BALANCE_PENDING' ? { formulas: { [key]: formula }, summary_formula: formula } : {}) }], totals: { [key]: value }, summary: value })
      respond({ source_id: url.searchParams.has('source_id') ? 1 : null, source_name: '虚构统计单位', editable: url.searchParams.has('source_id'), sources: [{ id: 1, name: '虚构统计单位', is_active: true }], date_from: url.searchParams.get('date_from'), date_to: key, month_from: url.searchParams.get('month_from'), month_to: key, months: [{ key, label: key }], tables: { inbound: table('INBOUND_PENDING', 4612), outbound: table('OUTBOUND_PENDING', 3564), balance: { ...table('BALANCE_PENDING', closing), formulas: { [key]: formula }, summary_formula: formula } } })
    } else if (url.pathname.startsWith('/api/')) respond({})
    else request.continue()
  })
  await page.goto(`${origin}/login`)
  await page.evaluate(() => localStorage.setItem('wms_token', 'inventory-formula-test'))
  for (const route of ['daily-inventory', 'monthly-inventory']) {
    closing = 1048
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(`${origin}/${route}`, { waitUntil: 'networkidle0' })
    const formulaText = await page.$eval('.balance-formula', (element) => element.innerText)
    assert.match(formulaText, /期末结余 = 期初结余 \+ 区间入库 − 区间出库 \+ 盘点调整/)
    assert.match(formulaText, /0 \+ 4612 − 3564 \+ \(0\) = 1048/)
    assert.match(await page.$eval('.inventory-section:last-child tbody td', (cell) => cell.title), /4612 − 3564/)
    await page.evaluate(() => {
      window.drawn = []
      const original = CanvasRenderingContext2D.prototype.fillText
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) { window.drawn.push(text); return original.call(this, text, ...args) }
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    })
    await page.click(`button[aria-label="${route === 'daily-inventory' ? '日度盘点' : '月度盘点'} · 结余复制结果"]`)
    await page.waitForSelector('.image-preview img', { visible: true })
    const drawn = (await page.evaluate(() => window.drawn)).join('')
    assert.ok(drawn.includes('结余公式') && drawn.includes('4612 − 3564') && drawn.includes('1048'))
    await page.keyboard.press('Escape')
    closing = -5
    await page.reload({ waitUntil: 'networkidle0' })
    assert.ok((await page.$eval('.balance-formula', (element) => element.innerText)).includes('当前存在负结余'))
    await page.click('.inventory-filter .el-select')
    await page.waitForFunction(() => [...document.querySelectorAll('.el-select-dropdown__item')].some((element) => element.textContent.trim() === '虚构统计单位' && element.getBoundingClientRect().height > 0))
    for (const element of await page.$$('.el-select-dropdown__item')) {
      if ((await element.evaluate((item) => item.textContent.trim())) === '虚构统计单位' && await element.isVisible()) { await element.click(); break }
    }
    const selectedResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/${route}` && new URL(response.url()).searchParams.get('source_id') === '1')
    await page.click('.inventory-filter > .el-button')
    await selectedResponse
    await page.waitForSelector('.el-loading-mask', { hidden: true })
    await page.$eval('.inventory-section:last-child tbody td', (element) => element.scrollIntoView({ block: 'center' }))
    await page.click('.inventory-section:last-child tbody td')
    await page.waitForSelector('.inventory-section:last-child .el-input-number input', { visible: true })
    assert.equal(await page.$eval('.inventory-section:last-child .el-input-number input', (input) => input.value), '-5')
    await page.click('.balance-formula h2')
    await page.waitForFunction(() => !document.querySelector('.inventory-section .el-input-number'))
    assert.equal(updates.length, 0, '查看负结余后直接失焦，不应写入 0')
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForFunction(() => !document.querySelector('.app-shell')?.getAnimations().length)
    assert.ok(await page.$eval('.balance-formula', (element) => element.getBoundingClientRect().right <= innerWidth + 1))
  }
  assert.deepEqual(errors, [])
  console.log('日/月结余公式、单元格公式、复制图片公式、负结余提示及手机布局验证通过')
} finally { await browser.close() }
