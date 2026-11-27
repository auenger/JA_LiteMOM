import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'

const origin = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = []; page.on('pageerror', err => errors.push(err.message))
  let writable = true, failSave = true
  const submissions = []
  const items = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, material_id: 1, business_date: '2026-09-01', original_business_date: '2026-09-01', material_name: '虚构测试粉末', unit: '袋', operator_name: '原仓管', created_at: '2026-09-01T02:00:00', old_inbound: '0', inbound: '10', old_outbound: '0', outbound: '2', inbound_change: '10', outbound_change: '2', balance_after: '8', note: '', edit_version: 0 }))
  await page.setRequestInterception(true)
  page.on('request', request => {
    const url = new URL(request.url()), path = url.pathname
    const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (path === '/api/auth/me') respond({ id: 1, username: 'test', name: '测试员', is_active: true, is_superadmin: false, permissions: ['material_daily_logs:view', ...(writable ? ['material_daily:update'] : [])] })
    else if (path === '/api/material-daily/logs/list') {
      const p = url.searchParams
      const matches = items.filter(i => (!p.get('date_from') || i.business_date >= p.get('date_from')) && (!p.get('date_to') || i.business_date <= p.get('date_to')) && i.material_name.includes(p.get('query') || '')).sort((a, b) => b.id - a.id)
      const size = Number(p.get('page_size')), next = Number(p.get('page'))
      respond({ items: matches.slice((next - 1) * size, next * size), total: matches.length })
    } else if (/\/api\/material-daily\/logs\/\d+$/.test(path) && request.method() === 'PUT') {
      const payload = JSON.parse(request.postData()); submissions.push(payload)
      if (failSave) { respond({ detail: '更正后 2026-09-02 的结余不足，请先核对入库日期和数量' }, 400); return }
      const item = items.find(i => i.id === Number(path.split('/').at(-1)))
      Object.assign(item, payload, { edit_version: 1, edited_by_name: '编辑员', edited_at: '2026-09-03T02:00:00' }); respond(item)
    } else if (/\/api\/material-daily\/logs\/\d+\/corrections$/.test(path)) respond({ items: [{ id: 1, old_business_date: '2026-09-01', business_date: '2026-09-02', old_inbound_change: '10', inbound_change: '12', old_outbound_change: '2', outbound_change: '2', old_note: '', note: '实际收货日期与数量更正', balance_after: '10', operator_name: '编辑员', created_at: '2026-09-03T02:00:00' }] })
    else if (path.startsWith('/api/')) respond({})
    else request.continue()
  })
  async function click(selector, label) {
    if (selector === '.el-table button') await page.waitForFunction(() => [...document.querySelectorAll('.el-overlay, .el-loading-mask')].every(e => e.getBoundingClientRect().height === 0 || getComputedStyle(e).visibility === 'hidden'))
    await page.waitForFunction((s, l) => [...document.querySelectorAll(s)].some(e => e.textContent.trim() === l && e.getBoundingClientRect().height > 0), {}, selector, label)
    for (const el of await page.$$(selector)) if (await el.isVisible() && await el.evaluate(e => e.textContent.trim()) === label) { await el.click(); return }
    throw new Error(`未找到 ${label}`)
  }
  async function enter(selector, value) { await page.click(selector, { clickCount: 3 }); await page.type(selector, value); await page.keyboard.press('Tab') }
  await page.goto(`${origin}/login`)
  await page.evaluate(() => localStorage.setItem('wms_token', 'material-log-test'))
  await page.goto(`${origin}/material-daily-logs`, { waitUntil: 'networkidle0' })
  await page.waitForFunction(() => document.querySelector('.el-table tbody')?.textContent.includes('虚构测试粉末'))
  await click('.el-table button', '编辑')
  await page.waitForSelector('.material-log-edit', { visible: true })
  assert.match(await page.$eval('.material-log-edit', e => e.innerText), /原仓管/)
  await enter('.material-log-edit .el-date-editor input', '2026-09-02')
  await enter('input[aria-label="本条入库变动"]', '12')
  await page.type('.material-log-edit textarea', '实际收货日期与数量更正')
  const failed = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/material-daily/logs/'))
  await click('.material-log-edit button', '保存更正'); assert.equal((await failed).status(), 400)
  await page.waitForFunction(() => document.body.textContent.includes('结余不足'))
  assert.ok(await page.$eval('.material-log-edit', e => e.getBoundingClientRect().height > 0))
  assert.equal(await page.$eval('input[aria-label="本条入库变动"]', e => Number(e.value)), 12)
  failSave = false
  const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/material-daily/logs/'))
  await click('.material-log-edit button', '保存更正'); assert.equal((await saved).status(), 200)
  await page.waitForSelector('.material-log-edit', { hidden: true })
  await page.waitForFunction(() => document.querySelector('.el-table tbody')?.textContent.includes('2026-09-02'))
  assert.equal(submissions.at(-1).business_date, '2026-09-02')
  assert.equal(submissions.at(-1).inbound_change, 12)
  assert.equal(submissions.at(-1).edit_version, 0)
  assert.match(await page.$eval('.el-table tbody', e => e.innerText), /原记录：0 → 10/)
  await click('.el-table button', '编辑历史')
  await page.waitForSelector('.material-log-history', { visible: true })
  assert.match(await page.$eval('.material-log-history', e => e.innerText), /2026-09-01 → 2026-09-02/)
  assert.match(await page.$eval('.material-log-history', e => e.innerText), /编辑员/)
  await page.click('.material-log-history .el-dialog__headerbtn')
  await page.waitForSelector('.material-log-history', { hidden: true })
  // Check that editing remains available on a non-first page.
  await enter('.log-filters input[placeholder="搜索原材料名称"]', '虚构测试粉末')
  await click('.log-filters button', '查询')
  await page.click('.table-pagination .btn-next')
  await page.waitForFunction(() => document.querySelector('.el-table tbody')?.querySelectorAll('tr').length === 1)
  await page.waitForSelector('.el-loading-mask', { hidden: true })
  await click('.el-table button', '编辑')
  await page.waitForSelector('.material-log-edit', { visible: true })
  await page.setViewport({ width: 390, height: 844 })
  assert.ok(await page.$eval('.material-log-edit', e => e.getBoundingClientRect().right <= innerWidth))
  await click('.material-log-edit button', '取消')
  await page.waitForSelector('.material-log-edit', { hidden: true })
  writable = false
  await page.reload({ waitUntil: 'networkidle0' })
  assert.equal(await page.$$eval('.el-table button', buttons => buttons.filter(b => b.textContent.trim() === '编辑').length), 0)
  assert.deepEqual(errors, [])
  console.log('出入库日志编辑、库存错误保留输入、日期与数量提交、原记录保留、编辑历史、手机布局及只读权限通过')
} finally { await browser.close() }
