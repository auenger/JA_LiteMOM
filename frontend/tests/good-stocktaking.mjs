import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import ts from 'typescript'
import puppeteer from 'puppeteer-core'

const code = ts.transpileModule(await readFile(new URL('../src/goodStocktaking.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const logic = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
for (const raw of ['', ' ', '0', '000', '12', '9007199254740991']) assert.notEqual(logic.parseCount(raw).kind, 'invalid', raw)
for (const raw of ['-1', '1.5', 'abc', 'NaN', 'Infinity', '1e3', '9007199254740992']) assert.equal(logic.parseCount(raw).kind, 'invalid', raw)
const makeRow = (id, quantity) => ({ source_id: id, source_name: `虚构单位${id}`, source_active: id !== 1, spec_id: 1, spec_name: '虚构规格', spec_active: true, book_quantity: quantity })
const first = [10, 4, 3, 2].map((q, i) => makeRow(i+1, q))
const draft = new Map([['1:1','12'], ['2:1','0'], ['3:1','3']])
assert.deepEqual(logic.summarize(first, draft), { book: '19', counted: 3, surplus: '2', shortage: '4' })
assert.equal(logic.summarize([makeRow(1, Number.MAX_SAFE_INTEGER),makeRow(2, Number.MAX_SAFE_INTEGER)], new Map()).book, '18014398509481982')
const base = { business_date: '2056-10-23', generated_at: '2056-10-23T10:30:00+08:00', rows: first }
for (const data of [{...base, rows:[first[0],first[0]]}, {...base, rows:[makeRow(1,9007199254740992)]}, {...base, generated_at:'garbage'}]) assert.throws(()=>logic.validateSnapshot(data))

// Independent CSV reader: handles quoted commas, escaped quotes, and embedded newlines.
function parseCsv(text) {
  const rows=[]; let row=[], field='', quoted=false
  text=text.replace(/^\ufeff/,'')
  for(let i=0;i<text.length;i++) {
    const c=text[i]
    if(c==='"') { if(quoted && text[i+1]==='"') {field+='"';i++} else quoted=!quoted }
    else if(c===','&&!quoted) {row.push(field);field=''}
    else if(c==='\r'&&text[i+1]==='\n'&&!quoted) {row.push(field);rows.push(row);row=[];field='';i++}
    else field+=c
  }
  assert.equal(quoted,false)
  return rows
}
for(const name of ['中文,双"引号\n换行','=1+1',' +1','-1','@name','\tname','\rname','\nname']) {
  const row={...first[0],source_name:name}
  const csv=logic.stocktakingCsv(base,[row],new Map([['1:1','0']]))
  assert.ok(csv.startsWith('\ufeff'))
  const parsed=parseCsv(csv)
  assert.equal(parsed.length,2)
  assert.equal(parsed[1][1],name.startsWith('中文')?name:"'"+name)
  assert.equal(parsed[1][5],'0');assert.equal(parsed[1][6],'-10')
}
assert.throws(()=>logic.stocktakingCsv(base,first,new Map([['99:1','abc']])))

const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5178'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox']})
const evidence = new URL('../../docs/features/good-stocktaking/evidence/', import.meta.url)
await mkdir(evidence, {recursive:true})
try {
  const page=await browser.newPage()
  await page.setViewport({width:1500,height:1100})
  const errors=[],requests=[],unexpected=[]
  page.on('pageerror',error=>errors.push(error.message))
  let mode='ready', calls=0, hold
  let permission=true
  const rows=[...first, ...Array.from({length:41},(_,i)=>makeRow(i+5,1))]
  rows[0].source_name='虚构甲单位'
  rows[4].source_name=' =虚构公式名称'
  let responseData={...base, rows}
  await page.setRequestInterception(true)
  page.on('request',request=>{
    const path=new URL(request.url()).pathname
    if(!path.startsWith('/api/')) return request.continue()
    requests.push({method:request.method(),path})
    const respond=(data,status=200)=>request.respond({status,contentType:'application/json',body:JSON.stringify(data)})
    if(path==='/api/auth/me') return respond({id:1,username:'viewer',name:'虚构测试员',is_superadmin:false,permissions:permission?['bottle_zones:view']:['sources:view']})
    if(path==='/api/menu-settings') return respond({groups:[{label:'钢瓶检测',items:[{path:'/bottle-zones',hidden:false,label:'原库存入口'}]}],version:1})
    if(path==='/api/good-stocktaking') {
      calls++
      if(mode==='hold') {hold=()=>respond(responseData);return}
      if(mode==='error') return respond({detail:'虚构网络故障'},500)
      if(mode==='forbidden') return respond({detail:'无权限'},403)
      return respond(responseData)
    }
    // Denied-route fallback can read sources; it must never read stocktaking.
    if(path==='/api/bottle-sources') return respond({items:[],total:0})
    unexpected.push({method:request.method(),path});return request.abort()
  })
  await page.goto(origin+'/login')
  await page.evaluate(()=>localStorage.setItem('wms_token','fictional-test'))
  await page.goto(origin+'/good-stocktaking',{waitUntil:'networkidle0'})
  await page.waitForSelector('.totals')
  assert.equal(await page.$eval('.totals',el=>el.innerText.replace(/\s+/g,' ')), '账面合计 60 只 已盘点 0 项 盘盈 0 只 盘亏 0 只')
  assert.ok(await page.$('button.nav-item[aria-label="良品库盘点"]'))
  assert.ok(await page.$('button.nav-item[aria-label="原库存入口"]'))
  const type=async(key,value)=>{
    const selector=`input[data-key="${key}"]`
    await page.$eval(selector,(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))},value)
  }
  await type('1:1','12');await type('2:1','0');await type('3:1','3')
  await page.waitForFunction(()=>document.querySelector('.totals').innerText.includes('已盘点 3'))
  assert.ok((await page.$eval('.totals',el=>el.innerText)).includes('盘亏 4'))
  // Capture the actual Blob generated by the download button.
  await page.evaluate(()=>{window.csvBlobs=[];const original=URL.createObjectURL;URL.createObjectURL=blob=>{window.csvBlobs.push(blob);return original(blob)}})
  const exportCsv=async()=>{await page.click('.export-csv');return page.evaluate(async()=>Array.from(new Uint8Array(await window.csvBlobs.at(-1).arrayBuffer())))}
  const csvBytes=await exportCsv()
  const exported=Buffer.from(csvBytes).toString('utf8')
  const parsed=parseCsv(exported)
  assert.equal(parsed.length,46);assert.equal(parsed[1][5],'12');assert.equal(parsed[2][5],'0');assert.equal(parsed[4][5],'')
  assert.equal(parsed[5][1],"' =虚构公式名称")
  assert.equal(parsed[1][8],base.business_date);assert.equal(parsed[1][9],base.generated_at)
  const countBefore=calls
  await page.click('.el-pagination .btn-next')
  await page.waitForSelector('input[data-key="21:1"]')
  await type('21:1','abc')
  assert.ok(await page.$eval('.export-csv',el=>el.disabled))
  await page.click('.source-filter')
  await page.waitForFunction(()=>[...document.querySelectorAll('.el-select-dropdown__item')].some(el=>el.getBoundingClientRect().height>0 && el.textContent.includes('虚构甲单位')))
  for(const option of await page.$$('.el-select-dropdown__item')) if(await option.isVisible() && (await option.evaluate(el=>el.textContent)).includes('虚构甲单位')) {await option.click();break}
  await page.waitForSelector('input[data-key="1:1"]')
  assert.equal(await page.$eval('input[data-key="1:1"]',el=>el.value),'12')
  assert.ok(await page.$eval('.export-csv',el=>el.disabled),'隐藏错误仍禁用导出')
  assert.equal(calls,countBefore)
  // Clear filters through the visible button, restore other page, and fix invalid raw text.
  async function clickText(text) {
    await page.evaluate(()=>window.scrollTo(0,0))
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible' && !el.disabled && el.innerText.trim()===label),{},text)
    await page.$$eval('button',(buttons,label)=>buttons.find(el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible' && !el.disabled && el.innerText.trim()===label)?.click(),text)
  }
  await clickText('清空筛选');await page.click('.el-pagination .btn-next');await page.waitForSelector('input[data-key="21:1"]');await type('21:1','')
  await page.click('.el-pagination .btn-prev');await page.waitForSelector('input[data-key="1:1"]')
  await page.evaluate(()=>window.scrollTo(0,0))
  await page.screenshot({path:new URL('good-stocktaking-mock.png',evidence).pathname,fullPage:true})
  await clickText('刷新账面');await page.waitForSelector('.el-message-box', {visible:true});await clickText('取消')
  await page.waitForSelector('.el-message-box', {hidden:true})
  assert.equal(calls,countBefore);assert.equal(await page.$eval('input[data-key="2:1"]',el=>el.value),'0')
  mode='error';await clickText('刷新账面');await page.waitForSelector('.el-message-box',{visible:true});await clickText('确认刷新')
  await page.waitForSelector('.el-message-box',{hidden:true})
  await page.waitForFunction(()=>document.querySelector('.snapshot-time').innerText.includes('旧账面'))
  assert.equal(await page.$eval('input[data-key="1:1"]',el=>el.value),'12')
  assert.ok(await page.$eval('input[data-key="1:1"]',el=>el.disabled))
  assert.equal(await page.$('.totals'),null)
  mode='hold';await clickText('重试读取账面');await page.waitForSelector('.el-message-box',{visible:true});await clickText('确认刷新')
  await page.waitForSelector('.el-message-box',{hidden:true})
  await page.waitForFunction(()=>document.querySelector('.export-reason').innerText.includes('正在加载'))
  assert.ok(await page.$eval('.export-csv',el=>el.disabled))
  while(!hold) await new Promise(resolve=>setTimeout(resolve,10))
  await hold();hold=null
  await page.waitForSelector('.totals')
  assert.equal(await page.$eval('input[data-key="1:1"]',el=>el.value),'')
  responseData={...base,rows:[]};mode='ready';await clickText('刷新账面')
  await page.waitForFunction(()=>document.querySelector('.el-table__empty-text')?.innerText==='当前无良品库存')
  assert.ok(await page.$eval('.export-csv',el=>el.disabled))
  responseData={...base,rows:[first[0],first[0]]};await clickText('刷新账面')
  await page.waitForFunction(()=>document.querySelector('.el-alert--error')?.innerText.includes('无效或重复'))
  responseData={...base,rows};await clickText('重试读取账面');await page.waitForSelector('.totals')
  await type('1:1','0');await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('.totals')
  assert.equal(await page.$eval('input[data-key="1:1"]',el=>el.value),'')
  mode='forbidden';await clickText('刷新账面');await page.waitForFunction(()=>document.querySelector('.el-alert--error')?.innerText.includes('无查看权限'))
  permission=false;const previous=calls;await page.reload({waitUntil:'networkidle0'})
  assert.ok(!page.url().endsWith('/good-stocktaking'))
  assert.equal(calls,previous)
  assert.equal(await page.$('button.nav-item[aria-label="良品库盘点"]'),null)
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[])
  assert.ok(requests.every(r=>r.method==='GET'))
  await writeFile(new URL('page-mock.csv',evidence),exported)
  await writeFile(new URL('browser-requests.json',evidence),JSON.stringify(requests,null,2))
  console.log('PASS: 纯函数边界/精确汇总/CSV独立解析；45行分页/筛选/隐藏错误/刷新取消与失败恢复/空和畸形响应/刷新草稿丢失/403和路由权限；全部API为GET。截图仅为模拟页面。')
} catch(error) {
  const pages=await browser.pages()
  for(const p of pages) if(p.url().includes('/good-stocktaking')) console.error('FAILURE PAGE', await p.$eval('.good-stocktaking',el=>el.innerText))
  throw error
} finally {await browser.close()}
