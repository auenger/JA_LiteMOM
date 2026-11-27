import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader']})
try {
 const page=await browser.newPage(),queried=[],errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.setRequestInterception(true)
 let calls=0
 page.on('request',async r=>{
  const url=new URL(r.url())
  const send=data=>r.respond({status:200,contentType:'application/json',body:JSON.stringify(data)})
  if(url.pathname==='/api/auth/me')return send({id:1,username:'test',name:'测试',is_superadmin:true,permissions:[]})
  if(url.pathname==='/api/factory-twin') {
   queried.push(url.searchParams.get('business_date'));calls++
   const quantities={PENDING:0,GOOD:calls,BAD:0,SCRAP:0,TEMPORARY:0}
   return send({business_date:calls===1?'2026-10-19':'2026-10-20',generated_at:new Date().toISOString(),totals:quantities,scrap_quantities:{INBOUND_SCRAP:0,INSPECTION_SCRAP:0},specs:[],sources:[],mapping:{},basis:'当前业务',warnings:[]})
  }
  if(url.pathname.startsWith('/api/'))return send({})
  return r.continue()
 })
 const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5179'
 await page.goto(origin+'/login',{waitUntil:'domcontentloaded'})
 await page.evaluate(()=>localStorage.setItem('wms_token','current-test'))
 await page.goto(origin+'/dashboard',{waitUntil:'domcontentloaded'})
 await page.waitForFunction(()=>document.querySelector('.inventory-heading b')?.textContent.trim()==='1 只')
 assert.equal(await page.$('.twin-actions .el-date-editor'),null)
 assert.match(await page.$eval('.inventory-heading',e=>e.textContent),/2026-10-19 当前实时库存/)
 await page.evaluate(()=>[...document.querySelectorAll('.twin-actions button')].find(e=>e.textContent.includes('刷新库存')).click())
 await page.waitForFunction(()=>document.querySelector('.inventory-heading b')?.textContent.trim()==='2 只')
 assert.match(await page.$eval('.inventory-heading',e=>e.textContent),/2026-10-20 当前实时库存/)
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
 await page.waitForFunction(()=>document.querySelector('.inventory-heading b')?.textContent.trim()==='3 只')
 assert.ok(queried.length>=3 && queried.every(day=>day===null),'首次、手动和恢复可见刷新都不锁定日期')
 assert.deepEqual(errors,[])
 console.log('仅当前库存、服务端日期、跨日刷新、手动刷新与恢复可见刷新通过')
} finally {browser.disconnect();browser.process()?.kill('SIGTERM')}
