import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { createAsset } from './assets.js'
import { areas } from './layout'

export function createFactoryScene(host: HTMLElement, onSelect: (id: string) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))
  renderer.setClearColor('#e8eeed')
  renderer.domElement.setAttribute('aria-label', '锦安特种设备三维厂区，传送带钢瓶循环示意，可拖动旋转和滚轮缩放')
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 400)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.maxPolarAngle = Math.PI / 2 - .08
  controls.minDistance = 10
  controls.maxDistance = 170
  const labels = new CSS2DRenderer()
  labels.domElement.className = 'factory-label-layer'
  labels.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none'
  const leaders=document.createElementNS('http://www.w3.org/2000/svg','svg')
  leaders.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
  const leaderLines=new Map<string,SVGLineElement>()
  for(const area of areas.filter(a=>a.zone)) {
    const line=document.createElementNS('http://www.w3.org/2000/svg','line')
    line.setAttribute('stroke','#74988c');line.setAttribute('stroke-width','1');line.setAttribute('stroke-opacity','.65')
    leaders.appendChild(line);leaderLines.set(area.id,line)
  }
  host.append(renderer.domElement, leaders, labels.domElement)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x82928f, 2.6))
  const sun = new THREE.DirectionalLight(0xffffff, 3)
  sun.position.set(-30, 70, 20); scene.add(sun)
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  function material(color: string) {
    if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness: .65, metalness: .16 }))
    return materials.get(color)!
  }
  function box(x: number,y: number,z: number,w: number,h: number,d: number,color: string) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w,h,d), material(color))
    mesh.position.set(x,y,z); scene.add(mesh); return mesh
  }
  box(0,-.65,0,78,1,78,'#c6d0cf')
  box(-39,1,0,.4,2,78,'#b9c5c5')
  box(0,1,39,78,2,.4,'#b9c5c5')
  box(-16,1,-39,46,2,.4,'#b9c5c5')
  box(29,1,-39,20,2,.4,'#b9c5c5')
  box(39,1,-23,.4,2,32,'#b9c5c5')
  box(39,1,23,.4,2,32,'#b9c5c5')
  for (let z=-35;z<36;z+=3) box(-3,.03,z,.12,.03,1.4,'#f4f1d2')
  const route = [[-34,-30],[-34,19],[-25,19],[-25,-25],[-14,-25],[-14,25],[-8,25],[-4,25],[-4,-35],[-34,-35],[-34,-30]]
  for (let i=1;i<route.length;i++) {
    const [ax,az]=route[i-1], [bx,bz]=route[i]
    box((ax+bx)/2,.07,(az+bz)/2,Math.max(.35,Math.abs(bx-ax)),.08,Math.max(.35,Math.abs(bz-az)),'#8a9d9f')
  }
  const pickables: THREE.Object3D[] = []
  const floors = new Map<string, THREE.Mesh>()
  const texts = new Map<string, HTMLElement>()
  const labelObjects = new Map<string, CSS2DObject>()
  function label(name: string, x:number,z:number,y=3) {
    const el=document.createElement('div'); el.className='factory-label'; el.textContent=name
    const object=new CSS2DObject(el);object.position.set(x,y,z);scene.add(object)
    return {el,object}
  }
  label('侧门',13,-39,1); label('大门',39,0,1)
  const cylinderGeometry = new THREE.CylinderGeometry(.36,.36,1.25,12)
  const shoulderGeometry = new THREE.SphereGeometry(.36,12,8)
  const valveGeometry = new THREE.CylinderGeometry(.09,.09,.22,8)
  for (const area of areas) {
    const floor=box(area.x,.03,area.z,area.w,.12,area.d,area.color)
    floor.userData.area=area.id;pickables.push(floor);floors.set(area.id,floor)
    const edge=new THREE.LineSegments(new THREE.EdgesGeometry(floor.geometry),new THREE.LineBasicMaterial({color:'#f8faf7'}))
    edge.position.copy(floor.position);scene.add(edge)
    const {el,object}=label(area.name,area.x,area.zone?area.z:area.z-area.d/2,area.zone?3.1:4)
    texts.set(area.id,el);labelObjects.set(area.id,object)
    if(area.owner)el.style.setProperty('--owner-color',area.color)
    if(area.zone) {
      // Fixed representative geometry: the authoritative count is the API label.
      for(let row=0;row<3;row++) for(let col=0;col<4;col++) {
        const x=area.x+(col-1.5)*1.15, z=area.z+(row-1)*1.3
        box(x,.22,z,1,.3,1.1,'#a38b68')
        const body=new THREE.Mesh(cylinderGeometry,material('#dce3e4'));body.position.set(x,1,z)
        const top=new THREE.Mesh(shoulderGeometry,material('#dce3e4'));top.position.set(x,1.6,z);top.scale.y=.55
        const valve=new THREE.Mesh(valveGeometry,material('#a78845'));valve.position.set(x,1.9,z)
        for(const mesh of [body,top,valve]) {mesh.userData.area=area.id;scene.add(mesh);pickables.push(mesh)}
      }
    } else {
      const asset=createAsset({type:area.equipment!,status:'offline',color:area.color})
      asset.scale.set(Math.min(area.w-1,4),area.id==='warehouse'?3:1.7,Math.min(area.d-1,5))
      asset.position.set(area.x,.12,area.z)
      asset.traverse(o=>{o.userData.area=area.id});scene.add(asset);pickables.push(asset)
      if(area.id==='warehouse') for(const z of [area.z-4,area.z+4]) {
        const rack=createAsset({type:'rack',status:'offline'});rack.scale.set(5,4,2);rack.position.set(area.x,.12,z)
        rack.traverse(o=>{o.userData.area=area.id});scene.add(rack);pickables.push(rack)
      }
    }
  }
  // Representative conveyor bottles share geometry/materials; never imply live telemetry.
  const movingBottles: THREE.Group[]=[]
  const segments=route.slice(1).map(([x,z],index)=>{
    const [ax,az]=route[index]!
    return {ax,az,x,z,length:Math.hypot(x-ax,z-az)}
  })
  const routeLength=segments.reduce((total,segment)=>total+segment.length,0)
  for(let index=0;index<24;index++) {
    const group=new THREE.Group()
    const body=new THREE.Mesh(cylinderGeometry,material(index%3===0?'#e1b46a':'#9abcc9'));body.position.y=1
    const shoulder=new THREE.Mesh(shoulderGeometry,material(index%3===0?'#e1b46a':'#9abcc9'));shoulder.position.y=1.6;shoulder.scale.y=.55
    const valve=new THREE.Mesh(valveGeometry,material('#99783f'));valve.position.y=1.9
    group.add(body,shoulder,valve);group.scale.setScalar(1.15);scene.add(group);movingBottles.push(group)
  }
  function moveBottles(elapsed:number) {
    movingBottles.forEach((group,index)=>{
      let distance=(index*routeLength/movingBottles.length+elapsed*3)%routeLength
      for(const segment of segments) {
        if(distance<=segment.length) {
          const t=distance/segment.length
          group.position.set(segment.ax+(segment.x-segment.ax)*t,.12,segment.az+(segment.z-segment.az)*t)
          break
        }
        distance-=segment.length
      }
    })
  }
  moveBottles(0)
  let selected: string | null=null
  let frame=0
  function render() {
    renderer.render(scene,camera);labels.render(scene,camera)
    // Keep overview legible; equipment labels appear when inspecting that station.
    const occupied: DOMRect[] = []
    const ordered = [...areas].sort((a,b)=>Number(b.id===selected)-Number(a.id===selected))
    for(const area of ordered) {
      const el=labelObjects.get(area.id)!.element
      el.style.display=area.zone || area.id===selected || area.id==='warehouse' || area.id==='furnace' ? '' : 'none'
      const specDetail=el.querySelector<HTMLElement>('.factory-spec-label')
      if(specDetail)specDetail.style.display='block'
      el.style.translate='0px 0px'
      if(el.style.display==='none')continue
      let rect=el.getBoundingClientRect(), offset=0
      while(occupied.some(r=>rect.left<r.right+3 && rect.right>r.left-3 && rect.top<r.bottom+3 && rect.bottom>r.top-3) && offset>-160) {
        offset-=12;el.style.translate=`0px ${offset}px`;rect=el.getBoundingClientRect()
      }
      occupied.push(rect)
      const line=leaderLines.get(area.id)
      if(line) {
        const bounds=host.getBoundingClientRect()
        const anchor=new THREE.Vector3(area.x,.3,area.z).project(camera)
        line.setAttribute('x1',String((anchor.x+1)*bounds.width/2))
        line.setAttribute('y1',String((1-anchor.y)*bounds.height/2))
        line.setAttribute('x2',String(rect.left+rect.width/2-bounds.left))
        line.setAttribute('y2',String(rect.bottom-bounds.top))
        line.style.display=anchor.z>1 || anchor.z< -1?'none':''
      }
    }
  }
  controls.addEventListener('change',render)
  const resize=new ResizeObserver(()=>{
    const {width,height}=host.getBoundingClientRect()
    if(!width || !height)return
    camera.aspect=width/height;camera.updateProjectionMatrix()
    if(!selected) {
      const distance=Math.max(105,90/camera.aspect)
      controls.target.set(0,0,0);camera.position.set(distance*.12,distance*1.15,distance*.55);controls.update()
    }
    renderer.setSize(width,height);labels.setSize(width,height);render()
  });resize.observe(host)
  function focus(id: string | null, top=false) {
    selected=id
    for(const [key,floor] of floors) floor.scale.y=key===id?3:1
    for(const [key,el] of texts) el.classList.toggle('is-selected',key===id)
    const area=areas.find(a=>a.id===id)
    const target=new THREE.Vector3(area?.x || 0,0,area?.z || 0)
    const distance=area?(Math.max(area.w,area.d)*1.5+10)*Math.max(1,1/camera.aspect):Math.max(105, 90 / camera.aspect)
    const destination=target.clone().add(top?new THREE.Vector3(0,distance,.01):new THREE.Vector3(distance*.12,distance*1.15,distance*.55))
    cancelAnimationFrame(frame)
    const start=performance.now(), from=camera.position.clone(), fromTarget=controls.target.clone()
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
    function tick(now:number) {
      const t=reduced?1:Math.min((now-start)/650,1), eased=1-Math.pow(1-t,3)
      camera.position.lerpVectors(from,destination,eased);controls.target.lerpVectors(fromTarget,target,eased);controls.update();render()
      if(t<1)frame=requestAnimationFrame(tick)
    }
    frame=requestAnimationFrame(tick)
  }
  const cancelMove=()=>cancelAnimationFrame(frame)
  controls.addEventListener('start',cancelMove)
  let down={x:0,y:0}
  const pointerDown=(e:PointerEvent)=>{down={x:e.clientX,y:e.clientY}}
  const pointerUp=(e:PointerEvent)=>{
    if(Math.hypot(e.clientX-down.x,e.clientY-down.y)>5)return
    const rect=renderer.domElement.getBoundingClientRect(), ray=new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1),camera)
    const hit=ray.intersectObjects(pickables,true)[0]
    if(hit?.object.userData.area)onSelect(hit.object.userData.area)
  }
  renderer.domElement.addEventListener('pointerdown',pointerDown)
  renderer.domElement.addEventListener('pointerup',pointerUp)
  const motionPreference=matchMedia('(prefers-reduced-motion: reduce)')
  let conveyorFrame=0,lastMotionFrame=0
  const motionStarted=performance.now()
  function animateConveyor(now:number) {
    if(now-lastMotionFrame>=1000/30) {
      moveBottles((now-motionStarted)/1000);render();lastMotionFrame=now
    }
    conveyorFrame=requestAnimationFrame(animateConveyor)
  }
  function syncConveyorAnimation() {
    renderer.domElement.setAttribute('aria-description',motionPreference.matches?'已按减少动态效果设置暂停传送带动画':'传送带钢瓶沿示意路线循环移动，不代表实时设备状态')
    cancelAnimationFrame(conveyorFrame)
    if(!document.hidden && !motionPreference.matches)conveyorFrame=requestAnimationFrame(animateConveyor)
    else {moveBottles(0);render()}
  }
  document.addEventListener('visibilitychange',syncConveyorAnimation)
  motionPreference.addEventListener('change',syncConveyorAnimation)
  syncConveyorAnimation()
  camera.position.set(12,115,55);controls.target.set(0,0,0);controls.update()
  return {
    focus,
    update(values: Record<string,{count:string;specs:string[]}>) {
      for(const area of areas) {
        const el=texts.get(area.id)!
        el.replaceChildren(document.createTextNode(area.name))
        if(area.zone) {
          const value=document.createElement('strong');value.textContent=values[area.id]?.count || '未关联';el.appendChild(value)
          const details=document.createElement('div');details.className='factory-spec-label'
          for(const text of values[area.id]?.specs || []) {const row=document.createElement('span');row.textContent=text;details.appendChild(row)}
          el.appendChild(details)
        }
      }
      render()
    },
    dispose() {
      cancelAnimationFrame(frame);cancelAnimationFrame(conveyorFrame)
      document.removeEventListener('visibilitychange',syncConveyorAnimation);motionPreference.removeEventListener('change',syncConveyorAnimation)
      resize.disconnect();controls.dispose()
      renderer.domElement.removeEventListener('pointerdown',pointerDown);renderer.domElement.removeEventListener('pointerup',pointerUp)
      const geometries=new Set<THREE.BufferGeometry>(), mats=new Set<THREE.Material>()
      scene.traverse(o=>{const m=o as THREE.Mesh;if(m.geometry)geometries.add(m.geometry);if(m.material)(Array.isArray(m.material)?m.material:[m.material]).forEach(x=>mats.add(x));if(o.userData.ownedMaterials)for(const mat of o.userData.ownedMaterials)mats.add(mat)})
      geometries.forEach(g=>g.dispose());mats.forEach(m=>m.dispose());renderer.dispose();renderer.domElement.remove();leaders.remove();labels.domElement.remove()
    },
  }
}
