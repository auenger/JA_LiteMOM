import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']})
try {
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message))
 let saved=null,settings={anchor_date:'2026-10-19',version:1,mapping:{tianshun:1},entries:[{source_id:1,spec_id:2,zone:'GOOD',quantity:778,included_adjustment_ids:[132]}],sources:[{id:1,name:'天顺测试'}],specs:[{id:2,name:'15kg'}],adjustments:[{id:132,source_id:1,spec_id:2,zone:'GOOD',business_date:'2026-10-19',quantity:22068}]}
 await page.setRequestInterception(true)
 page.on('request',r=>{
  const path=new URL(r.url()).pathname
  const send=data=>r.respond({status:200,contentType:'application/json',body:JSON.stringify(data)})
  if(path==='/api/auth/me')return send({id:1,username:'test',name:'测试',is_superadmin:true,permissions:[]})
  if(path==='/api/factory-twin/settings') {
   if(r.method()==='PUT'){saved=JSON.parse(r.postData());settings={...settings,...saved,version:saved.version+1}}
   return send(settings)
  }
  if(path.startsWith('/api/'))return send({})
  return r.continue()
 })
 const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5210'
 await page.goto(origin+'/login',{waitUntil:'domcontentloaded'})
 await page.evaluate(()=>localStorage.setItem('wms_token','baseline-test'))
 await page.goto(origin+'/factory-twin-settings',{waitUntil:'domcontentloaded'})
 await page.waitForSelector('.el-table__row .el-input-number input')
 assert.match(await page.$eval('.settings-content',e=>e.textContent),/保存前已发生/);assert.equal(await page.$('.settings-fields .el-date-editor'),null)
 const input=await page.$('.el-table__row .el-input-number input');await input.click({clickCount:3});await input.press('Backspace');await input.type('780');await input.press('Tab')
 await page.evaluate(()=>[...document.querySelectorAll('.twin-settings button')].find(e=>e.textContent.includes('保存配置')).click())
 await page.waitForFunction(()=>document.body.textContent.includes('配置已保存'))
 assert.deepEqual(saved.entries[0].included_adjustment_ids,[132]);assert.equal(saved.entries[0].quantity,780)
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('.el-table__row .el-input-number input')
 assert.equal(await page.$eval('.el-table__row .el-input-number input',e=>e.value),'780')
 assert.deepEqual(settings.entries[0].included_adjustment_ids,[132]);assert.deepEqual(errors,[])
 console.log('已含期初补录选择、修改数量后的保留、保存与重新加载通过')
} finally {browser.disconnect();browser.process()?.kill('SIGTERM')}
