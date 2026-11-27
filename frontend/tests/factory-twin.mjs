import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,timeout:120000,args:['--no-sandbox','--enable-unsafe-swiftshader']})
try {
 const page=await browser.newPage(), errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.setDefaultTimeout(60000)
 page.setDefaultNavigationTimeout(60000)
 await page.setViewport({width:1600,height:1200})
 let fail=false, restricted=false, savedPayload=null
 const queriedDates=[]
 let settings={anchor_date:'2026-10-10',version:1,mapping:{tianshun:1,huize:2},entries:[{source_id:1,spec_id:1,zone:'PENDING',quantity:80}],sources:[{id:1,name:'天顺（虚构）'},{id:2,name:'惠泽（虚构）'}],specs:[{id:1,name:'15kg'},{id:2,name:'5kg'}]}
 await page.setRequestInterception(true)
 page.on('request',r=>{
  const path=new URL(r.url()).pathname
  const respond=(data,status=200)=>{
   if(path==='/api/factory-twin' && status===200) {
    data.scrap_quantities={INBOUND_SCRAP:15,INSPECTION_SCRAP:9}
    data.specs.forEach((spec,index)=>spec.scrap_quantities=index===0?{INBOUND_SCRAP:15,INSPECTION_SCRAP:9}:{INBOUND_SCRAP:0,INSPECTION_SCRAP:0})
    data.sources.forEach(source=>{
     source.scrap_quantities=source.id===1?{INBOUND_SCRAP:6,INSPECTION_SCRAP:4}:{INBOUND_SCRAP:9,INSPECTION_SCRAP:5}
     source.specs.forEach((spec,index)=>spec.scrap_quantities=index===0?source.scrap_quantities:{INBOUND_SCRAP:0,INSPECTION_SCRAP:0})
    })
   }
   return r.respond({status,contentType:'application/json',body:JSON.stringify(data)})
  }
  if(path==='/api/auth/me')respond({id:1,username:'tester',name:'测试员',is_superadmin:!restricted,permissions:restricted?['dashboard:view']:[]})
  else if(path==='/api/factory-twin/settings') {
   if(r.method()==='PUT') {savedPayload=JSON.parse(r.postData());settings={...settings,...savedPayload,version:savedPayload.version+1}}
   respond(settings)
  } else if(path==='/api/factory-twin') {
   queriedDates.push(new URL(r.url()).searchParams.get('business_date'))
   if(fail)respond({detail:'测试刷新失败'},503)
   else respond({business_date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),generated_at:'2026-10-15T12:00:00+08:00',mapping:settings.mapping,anchor_date:settings.anchor_date,basis:'待检＝待检入库－已抄码；暂存、报废分别统计。',totals:{PENDING:126,GOOD:489,BAD:7,SCRAP:24,TEMPORARY:12},specs:[{spec_id:1,spec_name:'15kg',quantities:{PENDING:126,GOOD:430,BAD:7,SCRAP:24,TEMPORARY:12},total:599},{spec_id:2,spec_name:'5kg',quantities:{PENDING:0,GOOD:50,BAD:0,SCRAP:0,TEMPORARY:0},total:50},{spec_id:null,spec_name:'未填写规格',quantities:{PENDING:0,GOOD:9,BAD:0,SCRAP:0,TEMPORARY:0},total:9}],sources:[{id:1,name:'天顺（虚构）',quantities:{PENDING:80,GOOD:300,BAD:3,SCRAP:10,TEMPORARY:12},specs:[{spec_id:1,spec_name:'15kg',quantities:{PENDING:80,GOOD:241,BAD:3,SCRAP:10,TEMPORARY:12},total:346},{spec_id:2,spec_name:'5kg',quantities:{PENDING:0,GOOD:50,BAD:0,SCRAP:0,TEMPORARY:0},total:50},{spec_id:null,spec_name:'未填写规格',quantities:{PENDING:0,GOOD:9,BAD:0,SCRAP:0,TEMPORARY:0},total:9}]},{id:2,name:'惠泽（虚构）',quantities:{PENDING:46,GOOD:189,BAD:4,SCRAP:14,TEMPORARY:0},specs:[{spec_id:1,spec_name:'15kg',quantities:{PENDING:46,GOOD:189,BAD:4,SCRAP:14,TEMPORARY:0},total:253}]}]})
  } else if(path.startsWith('/api/'))respond({})
  else r.continue()
 })
 const origin=process.env.TEST_BASE_URL || 'http://127.0.0.1:5179'
 await page.goto(origin+'/login')
 await page.evaluate(()=>localStorage.setItem('wms_token','factory-test'))
 await page.goto(origin+'/dashboard',{waitUntil:'networkidle0'})
 await page.waitForSelector('.factory-label strong')
 assert.equal(await page.$eval('.inventory-heading b',e=>e.textContent.trim()),'658 只')
 assert.ok((await page.$eval('.twin-canvas',e=>e.textContent)).includes('300 只'))
 assert.equal(queriedDates.at(-1),null,'展示页始终使用服务端当前日期')
 assert.equal(await page.$('.twin-actions .el-date-editor'),null,'展示页不提供历史日期切换')
 assert.match(await page.$eval('.inventory-heading',e=>e.textContent),/当前实时库存/)
 assert.equal(await page.$('.model-fallback'),null)
 assert.equal(await page.$$eval('.factory-spec-label',els=>els.filter(el=>getComputedStyle(el).display!=='none').length),12,'全场总览下所有仓储区域常驻规格明细')
 assert.match(await page.$eval('.twin-canvas',e=>e.textContent),/5kg · 50 只/)
 assert.match(await page.$eval('.twin-canvas',e=>e.textContent),/天顺入库报废区6 只/)
 assert.match(await page.$eval('.twin-canvas',e=>e.textContent),/天顺检测后报废区4 只/)
 assert.match(await page.$eval('.twin-canvas',e=>e.textContent),/惠泽入库报废区9 只/)
 assert.match(await page.$eval('.twin-canvas',e=>e.textContent),/惠泽检测后报废区5 只/)
 assert.equal(await page.$$eval('.twin-totals strong',rows=>rows.reduce((n,row)=>n+Number(row.textContent.replace(/[^0-9-]/g,'')),0)),658,'拆分报废不重复计入全厂总数')
 const colors=await page.$$eval('.factory-label',els=>els.filter(el=>/^(天顺|惠泽)/.test(el.textContent)).map(el=>({name:el.firstChild.textContent,color:el.style.getPropertyValue('--owner-color')})))
 assert.equal(new Set(colors.filter(row=>row.name.startsWith('天顺')).map(row=>row.color)).size,1)
 assert.equal(new Set(colors.filter(row=>row.name.startsWith('惠泽')).map(row=>row.color)).size,1)
 assert.notEqual(colors.find(row=>row.name.startsWith('天顺')).color,colors.find(row=>row.name.startsWith('惠泽')).color)
 assert.equal(await page.$$eval('.spec-stock dd',rows=>rows.reduce((n,row)=>n+Number(row.textContent.replace(/[^0-9]/g,'')),0)),658)
 assert.match(await page.$eval('.spec-stock',e=>e.textContent),/未填写规格.*9/)

 await new Promise(resolve=>setTimeout(resolve,1000))
 await page.screenshot({path:'/tmp/jinan-factory-desktop.png',fullPage:true})
 const frame1=Buffer.from(await (await page.$('.twin-canvas canvas')).screenshot())
 await new Promise(resolve=>setTimeout(resolve,350))
 const frame2=Buffer.from(await (await page.$('.twin-canvas canvas')).screenshot())
 assert.equal(frame1.equals(frame2),false,'传送带钢瓶持续循环移动')
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
 await new Promise(resolve=>setTimeout(resolve,100))
 assert.match(await page.$eval('.twin-canvas canvas',el=>el.getAttribute('aria-description')),/暂停传送带动画/)
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'no-preference'}])
 await page.evaluate(()=>window.scrollTo(0,0))
 await page.click('.twin-expand')
 await page.waitForSelector('.factory-twin.is-expanded[role="dialog"]')
 assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden')
 assert.ok(await page.$eval('.factory-twin.is-expanded',el=>el.getBoundingClientRect().width>innerWidth*.95))
 await new Promise(resolve=>setTimeout(resolve,200))
 await page.screenshot({path:'/tmp/jinan-factory-fullscreen.png',fullPage:true})
 await page.keyboard.press('Escape')
 await page.waitForFunction(()=>!document.querySelector('.factory-twin.is-expanded'))
 assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden')

 const point=await page.$eval('.twin-canvas svg line:nth-child(6)',line=>{
  const rect=line.closest('.twin-canvas').getBoundingClientRect()
  return {x:rect.left+Number(line.getAttribute('x1')),y:rect.top+Number(line.getAttribute('y1'))}
 })
 await page.mouse.click(point.x,point.y)
 await page.waitForFunction(()=>document.querySelector('.scene-caption strong')?.textContent==='天顺良品区')
 const area=await page.$('.area-list button:nth-child(6)');await area.click()
 await page.waitForFunction(()=>document.querySelector('.scene-caption strong')?.textContent==='天顺良品区')
 assert.equal(await area.evaluate(e=>e.getAttribute('aria-pressed')),'true')
 assert.match(await page.$eval('.selected-stock',e=>e.textContent),/15kg.*241/)
 assert.match(await page.$eval('.selected-stock',e=>e.textContent),/5kg.*50/)
 assert.match(await page.$eval('.selected-stock',e=>e.textContent),/未填写规格.*9/)
 assert.equal(await page.$$eval('.selected-stock dd',rows=>rows.reduce((n,row)=>n+Number(row.textContent.replace(/[^0-9]/g,'')),0)),300)
 assert.ok(await page.$eval('.factory-label.is-selected .factory-spec-label',e=>getComputedStyle(e).display!=='none' && e.textContent.includes('未填写规格 · 9 只')))

 await new Promise(resolve=>setTimeout(resolve,750))
 await page.screenshot({path:'/tmp/jinan-factory-focus.png',fullPage:true})
 for(const name of ['全厂视角','俯视布局']) {
  await page.evaluate(name=>[...document.querySelectorAll('.twin-actions button')].find(e=>e.textContent.includes(name)).click(),name)
  await page.waitForFunction(()=>document.querySelector('.scene-caption strong')?.textContent==='全厂总览')
 }
 await page.focus('.area-list button');await page.keyboard.press('Enter')
 assert.equal(await page.$eval('.area-list button',e=>e.getAttribute('aria-pressed')),'true')
 fail=true
 await page.evaluate(()=>[...document.querySelectorAll('.twin-actions button')].find(e=>e.textContent.includes('刷新库存')).click())
 await page.waitForFunction(()=>document.querySelector('.factory-twin')?.textContent.includes('测试刷新失败'))
 assert.ok((await page.$eval('.twin-canvas',e=>e.textContent)).includes('数据不可用'))
 assert.equal(await page.$('.spec-stock'),null,'更新失败不展示旧规格数量')
 for(const width of [760,390]) {
  await page.setViewport({width,height:1000})
  await new Promise(resolve=>setTimeout(resolve,300))
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow at ${width}`)
  await page.click('.twin-expand')
  await page.waitForSelector('.factory-twin.is-expanded')
  assert.ok(await page.$eval('.twin-canvas',el=>el.getBoundingClientRect().height>300))
  await page.click('.twin-expand')
  await page.waitForFunction(()=>!document.querySelector('.factory-twin.is-expanded'))
 }
 await page.screenshot({path:'/tmp/jinan-factory-mobile.png',fullPage:true})
 // Configuration survives a page reload.
 await page.setViewport({width:1500,height:1100})
 await page.goto(origin+'/factory-twin-settings',{waitUntil:'networkidle0'})
 await page.waitForSelector('.twin-settings .el-table__row')
 await page.click('.twin-settings .el-table__row td:nth-child(3) .el-select__wrapper')
 await page.waitForFunction(()=>[...document.querySelectorAll('.el-select-dropdown__item')].some(el=>el.textContent.includes('检测后报废区')))
 assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.el-select-dropdown__item')].some(el=>el.textContent==='入库报废区')))
 await page.evaluate(()=>[...document.querySelectorAll('.el-select-dropdown__item')].find(el=>el.textContent==='检测后报废区').click())
 const quantity=await page.$('.twin-settings .el-table__row .el-input-number input')
 await quantity.click({clickCount:3});await quantity.press('Backspace');await quantity.type('90');await quantity.press('Tab')
 await page.evaluate(()=>[...document.querySelectorAll('.twin-settings button')].find(el=>el.textContent.includes('保存配置')).click())
 await page.waitForFunction(()=>document.body.textContent.includes('配置已保存，填写数量'))
 assert.equal(savedPayload.entries[0].quantity,90)
 assert.equal(savedPayload.entries[0].zone,'INSPECTION_SCRAP')
 assert.equal(savedPayload.anchor_date,'2026-10-10')
 assert.equal(savedPayload.version,1)
 assert.deepEqual(savedPayload.mapping,{tianshun:1,huize:2})
 await page.reload({waitUntil:'networkidle0'})
 assert.equal(await page.$eval('.twin-settings .el-table__row .el-input-number input',el=>el.value),'90')
 await page.screenshot({path:'/tmp/jinan-factory-settings.png',fullPage:true})
 await page.setViewport({width:390,height:1000})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'配置页手机布局')
 restricted=true;fail=false
 await page.goto(origin+'/factory-twin-settings',{waitUntil:'networkidle0'})
 assert.ok(page.url().endsWith('/dashboard'),'无配置权限时路由返回可访问页面')
 assert.equal(await page.$('a[href="/factory-twin-settings"]'),null)
 assert.deepEqual(errors,[])
 console.log('数字孪生：两类报废分区与配置、合计不重复、规格常驻、客户配色、区域聚焦、全屏/退出、循环动画/减少动态、刷新失败、手机布局、锚点配置保存及权限通过')
} finally {await browser.close()}
