import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, pipe: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1050 })
  const errors = [], posts = [], queries = [], manualPosts = []
  let withBad = false
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if(msg.type() === 'error') console.log('browser console', msg.text()) })
  await page.setRequestInterception(true)
  page.on('request', req => {
    const url = new URL(req.url())
    const respond = data => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
    if (url.pathname === '/api/auth/me') respond({ id: 1, name: '虚构测试员', username: 'test', is_superadmin: true, permissions: [] })
    else if (url.pathname === '/api/options') respond({ sources: [{ id: 1, name: '虚构供瓶单位甲', is_default: true }, { id: 2, name: '虚构供瓶单位乙' }], specs: [{ id: 1, name: '15kg' }] })
    else if (url.pathname === '/api/bottle-zones') respond({ zones: { scrap: 7 }, stock_by_spec: [{ spec_id: 1, spec_name: '15kg', temporary_scrap: 5, inspected_scrap: 2, scrap: 7, total: 7 }], bottles: { items: [], total: 0 }, adjustments: [] })
    else if (url.pathname === '/api/bottle-inventory-adjustments' && req.method() === 'POST') { manualPosts.push(JSON.parse(req.postData())); respond({ id: 1 }) }
    else if (url.pathname === '/api/quick-outbound/availability') respond({ 1: { good: 0, bad: withBad ? 5 : 0, anonymous_bad: withBad ? 3 : 0, verified_bad: withBad ? 2 : 0, temporary: 0, temporary_scrap: 5, inspected_scrap: 2, selectable_scrap: 2 } })
    else if (url.pathname === '/api/quick-outbound/bottle-candidates') {
      queries.push(url)
      respond({ items: [{ id: 101, body_code: 'MOCK-SCRAP-001', spec_id: 1, source_id: 1, zone: 'SCRAP', coding_date: '2026-10-16' }, { id: 102, body_code: 'MOCK-SCRAP-002', spec_id: 1, source_id: 1, zone: 'SCRAP', coding_date: '2026-10-16' }], total: 2 })
    } else if (url.pathname === '/api/quick-outbound' && req.method() === 'POST') { posts.push(JSON.parse(req.postData())); respond({ id: 1 }) }
    else if (url.pathname.startsWith('/api/')) respond({})
    else req.continue()
  })
  const origin = process.env.TEST_BASE_URL || 'http://127.0.0.1:5185'
  await page.goto(`${origin}/login`)
  await page.evaluate(() => localStorage.setItem('wms_token', 'scrap-ui-test'))
  await page.goto(`${origin}/quick-outbound`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.spec-line')
  const labels = await page.$$eval('.spec-line > label', els => els.map(x => x.textContent))
  assert(labels.some(x => x.startsWith('暂存报废') && x.includes('可用 5')))
  assert(labels.some(x => x.startsWith('检后报废') && x.includes('可用 2')))
  assert.equal(await page.$$eval('.spec-line > label:nth-of-type(4) input', els => els.length), 0, '检后报废不能手填数量')
  await page.click('.spec-line > label:nth-of-type(3) input')
  await page.type('.spec-line > label:nth-of-type(3) input', '3')
  await page.click('.scrap-select')
  await page.waitForSelector('.el-dialog .el-checkbox')
  assert.equal(queries.at(-1).searchParams.get('zone'), 'SCRAP')
  assert.equal(queries.at(-1).searchParams.get('source_id'), '1')
  assert.equal(queries.at(-1).searchParams.get('spec_id'), '1')
  assert.equal(await page.$('.el-message-box'), null, '检后报废不能出现仅填数量选项')
  const checks = await page.$$('.el-dialog .el-checkbox')
  await page.evaluate(async () => { await Promise.all(document.querySelector('.el-overlay').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))) })
  await checks[0].click(); await checks[1].click()
  await page.waitForFunction(() => document.querySelector('.candidate-context')?.textContent.includes('已选择 2 只'))
  await page.click('.el-dialog__footer .el-button--primary')
  await page.waitForSelector('.el-dialog', { hidden: true })
  await page.waitForFunction(() => document.querySelector('.scrap-select')?.textContent.includes('已选 2 只'))
  assert.equal(await page.$eval('.context-card strong', el => el.textContent), '5')
  await page.click('.quick-action')
  await page.waitForFunction(() => document.querySelector('.el-message')?.textContent.includes('快速出库成功'))
  assert.equal(posts.length, 1)
  assert.equal(posts[0].lines[0].temporary_scrap_quantity, 3)
  assert.equal(posts[0].lines[0].inspected_scrap_quantity, 2)
  assert.deepEqual(posts[0].lines[0].scrap_bottle_ids, [101, 102])
  // Unit change must clear all selected bottle IDs and both scrap quantities.
  await page.click('.scrap-select')
  await page.waitForFunction(() => [...document.querySelectorAll('.el-dialog .el-checkbox')].some(el => el.getBoundingClientRect().height))
  await page.evaluate(async () => { await Promise.all(document.querySelector('.el-overlay').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))) })
  await (await page.$$('.el-dialog .el-checkbox'))[0].click()
  await page.click('.el-dialog__footer .el-button--primary')
  await page.waitForSelector('.el-dialog', { hidden: true })
  await page.waitForFunction(() => document.querySelector('.scrap-select')?.textContent.includes('已选 1 只'))
  await page.click('.choice:nth-child(2)')
  await page.waitForFunction(() => document.querySelector('.scrap-select')?.textContent.includes('选择瓶子'))
  assert.equal(await page.$eval('.context-card strong', el => el.textContent), '0')
  withBad = true
  await page.reload({ waitUntil: 'networkidle0' })
  const badLabel = await page.$eval('.spec-line > label:nth-of-type(5)', el => el.textContent)
  assert(badLabel.includes('可用 5') && badLabel.includes('在库瓶 2') && badLabel.includes('补录 3'))
  await page.click('.spec-line > label:nth-of-type(5) input')
  await page.waitForSelector('.el-message-box', { visible: true })
  assert((await page.$eval('.el-message-box', el => el.textContent)).includes('自动关联在库不良品'))
  await page.evaluate(async () => { await Promise.all(document.querySelector('.el-overlay').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))) })
  await page.click('.el-message-box__btns .el-button:not(.el-button--primary)')
  await page.waitForSelector('.el-message-box', { hidden: true })
  await page.click('.spec-line > label:nth-of-type(5) input')
  await page.type('.spec-line > label:nth-of-type(5) input', '4')
  await page.click('.quick-action')
  await page.waitForFunction(() => document.querySelector('.el-message')?.textContent.includes('快速出库成功'))
  assert.equal(posts.length, 2)
  assert.equal(posts[1].lines[0].bad_quantity, 4)
  assert.deepEqual(posts[1].lines[0].bad_bottle_ids, [])
  await page.goto(`${origin}/bottle-zones`, { waitUntil: 'networkidle0' })
  assert((await page.$eval('.spec-stock', el => el.textContent)).includes('检后报废'))
  for (const button of await page.$$('.page-header .el-button')) {
    if ((await button.evaluate(el => el.textContent)).includes('库存补录')) { await button.click(); break }
  }
  await page.waitForSelector('.el-dialog', { visible: true })
  await page.evaluate(async () => { await Promise.all(document.querySelector('.el-overlay').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))) })
  for (const radio of await page.$$('.el-dialog .el-radio-button')) {
    if ((await radio.evaluate(el => el.textContent)) === '暂存报废') { await radio.click(); break }
  }
  await page.waitForFunction(() => document.querySelectorAll('.el-dialog .el-select').length === 2)
  await (await page.$$('.el-dialog .el-select'))[1].click()
  await page.waitForFunction(() => [...document.querySelectorAll('.el-select-dropdown__item')].some(el => el.textContent.trim() === '虚构供瓶单位乙' && el.getBoundingClientRect().height))
  for (const option of await page.$$('.el-select-dropdown__item')) {
    if ((await option.evaluate(el => el.textContent.trim())) === '虚构供瓶单位乙' && await option.isVisible()) { await option.click(); break }
  }
  await page.click('.el-dialog__footer .el-button--primary')
  await page.waitForSelector('.el-dialog', { hidden: true })
  assert.equal(manualPosts.length, 1)
  assert.equal(manualPosts[0].source_id, 2)
  assert.equal(manualPosts[0].zone, 'SCRAP')
  assert.deepEqual(errors, [])
  console.log('快速出库：两类报废独立、必须选瓶、单位切换清空、不良品在库＋补录及数量出库均通过')
} finally { await browser.close() }
