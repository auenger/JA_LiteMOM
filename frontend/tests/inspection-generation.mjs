import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', pipe: true, args: ['--no-sandbox', '--disable-gpu', '--no-first-run'] })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const user = { id: 1, username: 'admin', name: '超级管理员', is_active: true, is_superadmin: true, permissions: [] }
  const documents = [], payloads = [], dateRequests = []
  const names = { 1: '甲客户', 2: '乙客户' }
  let failNextDates = false, delayNextDates = false
  const daysFor = customer => [
    { date: '2026-10-01', quantity: documents.some(doc => doc.source_id === customer) ? 0 : customer === 1 ? 3 : 1, customer_count: 1, generated: documents.some(doc => doc.source_id === customer), selectable: !documents.some(doc => doc.source_id === customer) },
    { date: '2026-10-02', quantity: documents.some(doc => doc.source_id === customer) ? 0 : customer === 1 ? 2 : 1, customer_count: 1, generated: documents.some(doc => doc.source_id === customer), selectable: !documents.some(doc => doc.source_id === customer) },
    { date: '2026-10-03', quantity: 0, customer_count: 0, generated: true, selectable: false },
    { date: '2026-10-04', quantity: 0, customer_count: 0, generated: false, selectable: false },
  ]
  await page.setRequestInterception(true)
  page.on('request', async request => {
    const url = new URL(request.url()), path = url.pathname
    const json = (value, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(value) })
    if (path === '/api/auth/me') json(user)
    else if (path === '/api/options') json({ sources: [{ id: 1, name: names[1], is_active: true }, { id: 2, name: names[2], is_active: true }, { id: 3, name: '停用客户', is_active: false }], specs: [], users: [] })
    else if (path === '/api/inspection-documents/generation-dates') {
      const customer = Number(url.searchParams.get('customer_id'))
      assert.ok(customer === 1 || customer === 2, '日期请求必须带客户')
      dateRequests.push(customer)
      if (failNextDates) { failNextDates = false; return json({ detail: '日期加载失败' }, 500) }
      if (delayNextDates) { delayNextDates = false; await new Promise(resolve => setTimeout(resolve, 600)) }
      json(daysFor(customer))
    } else if (path === '/api/inspection-documents/generate') {
      const payload = JSON.parse(request.postData()); payloads.push(payload)
      const doc = { id: documents.length + 1, document_no: `JY${payload.document_date.replaceAll('-', '')}-${documents.length + 1}`, inspection_date: payload.document_date, source_dates: payload.inspection_dates, source_id: payload.customer_id, customer_name: names[payload.customer_id], inspector_name: '', total_quantity: payload.customer_id === 1 ? 5 : 2, lines: [], status: 'ACTIVE', created_at: '2026-10-02T10:00:00' }
      documents.push(doc); json([doc])
    } else if (path === '/api/inspection-documents') json({ items: documents, total: documents.length })
    else if (/^\/api\/inspection-documents\/\d+$/.test(path)) json(documents.find(doc => doc.id === Number(path.split('/').at(-1))))
    else if (path.startsWith('/api/')) json({})
    else request.continue()
  })
  const clickText = async (selector, label) => page.$$eval(selector, (elements, text) => elements.find(element => element.textContent.includes(text)).click(), label)
  async function chooseCustomer(name) {
    await page.click('.generation-customer .el-select__wrapper')
    await page.waitForFunction(text => {
      const item = [...document.querySelectorAll('.el-select-dropdown__item')].find(item => item.textContent.includes(text) && item.getBoundingClientRect().height > 0)
      if (!item) return false
      item.click()
      return true
    }, {}, name)
  }
  async function chooseDatesAndReport(quantity) {
    await page.waitForFunction(() => document.querySelectorAll('.generation-days input').length === 4 && !document.querySelector('.generation-calendar .el-loading-mask'))
    assert.deepEqual(await page.$$eval('.generation-days input', inputs => inputs.map(input => input.disabled)), [false, false, true, true])
    await clickText('.generation-toolbar button', '全选')
    assert.match(await page.$eval('.el-dialog__body', element => element.textContent), new RegExp(`已选 2 天数据，共 ${quantity} 只钢瓶`))
    assert.equal(await page.$$eval('.el-dialog__footer button', buttons => buttons.find(button => button.textContent.includes('按客户合并生成')).disabled), true)
    await page.click('input[placeholder="选择检验单日期"]')
    await page.keyboard.type('2026-10-08')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('input[placeholder="选择检验单日期"]')?.value === '2026-10-08')
  }
  await page.goto(baseUrl)
  await page.evaluate(value => { localStorage.setItem('wms_token', 'test-token'); localStorage.setItem('wms_user', JSON.stringify(value)) }, user)
  await page.goto(`${baseUrl}/inspection-documents?date=2026-10-01&generate=1`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.generation-customer')
  assert.equal(payloads.length, 0, '快捷入口应先弹出客户选择框')
  assert.equal(dateRequests.length, 0, '未选客户不能查询全局日期')
  assert.equal(await page.$eval('.generation-toolbar input', input => input.value), '2026-10')
  failNextDates = true
  await chooseCustomer('甲客户')
  await page.waitForFunction(() => document.querySelector('.el-dialog__body')?.textContent.includes('日期加载失败，请重试'))
  await clickText('.el-dialog__body button', '重新加载')
  await chooseDatesAndReport(5)
  // Switching customers clears both selected dates and the report date.
  await chooseCustomer('乙客户')
  await page.waitForFunction(() => document.querySelector('.generation-days small')?.textContent === '1 只待生成')
  assert.equal(await page.$$eval('.generation-days input:checked', inputs => inputs.length), 0)
  assert.equal(await page.$('input[placeholder="选择检验单日期"]'), null)
  // A slow response from the previous customer cannot replace the new customer's calendar.
  delayNextDates = true
  await chooseCustomer('甲客户')
  await page.waitForFunction(() => !!document.querySelector('.generation-calendar .el-loading-mask'))
  await chooseCustomer('乙客户')
  await new Promise(resolve => setTimeout(resolve, 800))
  assert.equal(await page.$eval('.generation-days small', element => element.textContent), '1 只待生成')
  await chooseCustomer('甲客户')
  await chooseDatesAndReport(5)
  await page.setViewport({ width: 390, height: 844 })
  await page.screenshot({ path: '../artifacts/inspection-generation-mobile.png', fullPage: true })
  assert.ok(await page.$eval('.el-dialog', element => element.getBoundingClientRect().width <= window.innerWidth))
  await clickText('.el-dialog__footer button', '按客户合并生成')
  await page.waitForSelector('.detail-header')
  assert.deepEqual(payloads, [{ customer_id: 1, inspection_dates: ['2026-10-01', '2026-10-02'], document_date: '2026-10-08', spec_ids: null }])
  assert.match(await page.$eval('.detail-header', element => element.textContent), /来源日期 2026-10-01、2026-10-02/)
  await page.setViewport({ width: 1280, height: 900 })
  await clickText('.page-header button', '生成检验单')
  await page.waitForSelector('.generation-customer')
  await chooseCustomer('乙客户')
  await chooseDatesAndReport(2)
  await clickText('.el-dialog__footer button', '按客户合并生成')
  await page.waitForFunction(() => document.querySelector('.detail-header')?.textContent.includes('JY20261008-2'))
  assert.deepEqual(payloads[1], { customer_id: 2, inspection_dates: ['2026-10-01', '2026-10-02'], document_date: '2026-10-08', spec_ids: null })
  assert.equal(documents.length, 2)
  assert.deepEqual(errors, [])
  console.log('先选客户、日期加载重试、切换清空、慢响应隔离、同日期两客户独立生成及手机布局通过')
} finally { await browser.close() }
