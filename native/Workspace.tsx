import { Picker, Image, signal, Text, View, List, computed, Scroll } from "nsh";
import { Input } from "nsh/base";
import process from "process";

const sections = [
  ["productTypes", "Danh mục", "product-types"], ["products", "Sản phẩm", "products"],
  ["designs", "Thiết kế", "designs"], ["mockups", "Mockup", "mockups"],
  ["jobs", "AI Studio", "ai"], ["templates", "Mẫu lệnh", "templates"],
  ["stores", "Shopify", "stores"], ["orders", "Đơn hàng", "orders"],
] as const;
type Section = typeof sections[number];
type Placement={x:number;y:number;width:number;height:number;rotation:number};
type Layout={surfaceId:string;artworkUrl:string;placement:Placement;layers?:unknown[];colorArtworks?:unknown};
interface Row {
  id: string; title?: string; name?: string; kind?: string; status?: string;
  mockupBackgroundColor?:string; catalog?:{layouts:Layout[];typeSnapshot:{surfaces:{id:string;kind:string;views:string[]}[]}}; imageUrl?:string;
  material?: string; description?: string; revision?: number; currency?: string;
  colors?: {name:string; hex:string}[];
  sizes?: {name:string; price:number}[];
  surfaces?: {name:string; widthMm:number; heightMm:number; dpi:number}[];
}
type State = Partial<Record<Section[0],Row[]>>;
const label = (row:Row) => row.title || row.name || row.id;
const origin = process.env.POD_WORKSPACE_ORIGIN;
async function request(path:string, body?:unknown) {
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Mở ứng dụng từ POD Studio.");
  const res = await fetch(origin + path, body ? {
    method:"POST", headers:{"content-type":"application/json","x-pod-session":process.env.POD_WORKSPACE_SESSION},
    body:JSON.stringify(body)
  } : {});
  if (!res.ok) throw Error((await res.json() as {error:string}).error || String(res.status));
  return res.json();
}

function Action(props:{text:string;press:()=>void}) {
  return <View role="button" class="bg-[#176454] rounded-lg px-4 py-3 hover:bg-[#217d69]" onPress={props.press}>
    <Text class="text-white font-semibold">{props.text}</Text>
  </View>;
}

export function Workspace(props:{initial?:State}) {
  const data = signal<State>(props.initial ?? {});
  const tab = signal<Section>(sections[0]);
  const query = signal("");
  const selected = signal<Row|null>(null);
  const title = signal("");
  const message = signal("");
  const background = signal("");
  const side = signal("front");
  const preview = signal("");
  const busy = signal(false);
  const design = signal<Row|null>(null);
  const placement = signal<Placement|null>(null);
  const editable = computed(()=>{
    const catalog=selected()?.catalog;
    const first=catalog?.layouts?.[0];
    const surface=catalog?.typeSnapshot?.surfaces?.find(s=>s.id===first?.surfaceId);
    return first?.artworkUrl && !first.layers && !first.colorArtworks && surface?.kind==="flat" &&
      surface.views.includes("front") ? first.placement : null;
  });
  async function importDesign() {
    try {
      const [image]=await Picker.pickImages();
      if (!image) return;
      const file=image.file;
      if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size>25*1024*1024)
        throw Error("Chọn ảnh PNG, JPEG hoặc WebP tối đa 25 MB.");
      const bytes=new Uint8Array(await file.arrayBuffer());
      const parts:string[]=[];
      for(let i=0;i<bytes.length;i+=12288) parts.push(btoa(String.fromCharCode(...bytes.subarray(i,i+12288))));
      const asset=await request("/api/assets",{name:file.name,dataUrl:"data:"+file.type+";base64,"+parts.join("")}) as {id:string};
      const id=crypto.randomUUID();
      await request("/api/records/designs",{id,title:file.name,imageUrl:"/assets/"+asset.id,tags:[],createdAt:new Date().toISOString()});
      query.set(""); await refresh(id);
    } catch(e) {message.set(String(e));}
  }
  function transform(dx:number,dy:number,factor=1,angle=0) {
    const p=placement() ?? editable();
    if (!p) return;
    const width=p.width*factor,height=p.height*factor;
    placement.set({x:p.x+dx+(p.width-width)/2,y:p.y+dy+(p.height-height)/2,
      width,height,rotation:p.rotation+angle});
    side.set("front"); preview.set(""); void render(false);
  }
  let requestNumber=0;
  async function apply() {
    const row=selected(), art=design();
    if (!row || !art || busy()) return;
    busy.set(true);
    try {
      const productId=crypto.randomUUID();
      const result=await request("/api/catalog/batch",{batchId:crypto.randomUUID(),designId:art.id,
        items:[{typeId:row.id,productId}]}) as {errors:{error:string}[]};
      if (result.errors.length) throw Error(result.errors[0].error);
      tab.set(sections[1]); query.set(""); await refresh(productId);
    } catch(e) {message.set(String(e));}
    finally {busy.set(false);}
  }
  async function render(save:boolean) {
    const row=selected();
    if (!row) return;
    const generation=++requestNumber;
    try {
      message.set("Đang dựng ảnh…");
      const result=await request("/api/workspace/render",{id:row.id,revision:row.revision,
        background:background(),view:side(),save,placement:placement()}) as {preview:string;saved:boolean};
      if (row!==selected() || generation!==requestNumber) return;
      if (result.preview) preview.set(origin+result.preview);
      message.set(result.saved ? "Đã xuất WebP." : "");
    } catch(e) {if (generation===requestNumber) message.set(String(e));}
  }
  async function updateProduct() {
    const row=selected();
    if (!row?.catalog || !title().trim()) return;
    try {
      const moved=placement();
      const patch=moved && editable() ? {placement:moved,catalog:{...row.catalog,layouts:row.catalog.layouts.map((l,i)=>i?l:{...l,placement:moved})}} : {};
      await request("/api/records/products",{...patch,id:row.id,revision:row.revision,title:title().trim(),
        mockupBackgroundColor:background(),status:"draft"});
      await refresh(row.id);
    } catch(e) {message.set(String(e));}
  }
  const rows = computed(() => (data()[tab()[0]] ?? []).filter(row =>
    [label(row),row.kind,row.material,row.status].join(" ").toLowerCase().includes(query().trim().toLowerCase())));
  function select(row:Row|null) { requestNumber++; message.set(""); placement.set(null); selected.set(row); background.set(row?.mockupBackgroundColor || "#e8e6e2"); preview.set(""); side.set("front"); title.set(row ? label(row) : ""); }
  async function refresh(id?:string) {
    try {
      message.set("Đang tải…");
      data.set(await request("/api/state") as State);
      select(rows().find(row=>row.id===id) ?? null);
      message.set("");
    } catch(e) {message.set(String(e));}
  }
  async function open(route:string) {
    try {await request("/api/workspace/open",{route}); message.set("");}
    catch(e) {message.set(String(e));}
  }
  async function save(copy:boolean) {
    const row=selected();
    if (!row || !title().trim()) return;
    try {
      const change = copy ? {...row, id:undefined, createdAt:undefined, updatedAt:undefined,
        legacyProductId:undefined, status:"draft", title:title().trim()+" (bản sao)"} :
        {id:row.id,revision:row.revision,title:title().trim()};
      await request("/api/records/productTypes",change);
      query.set("");
      await refresh(copy ? undefined : row.id);
    } catch(e) {message.set(String(e));}
  }
  if (!props.initial) void refresh();
  return <View class="flex-1 flex-row bg-[#f4f5f1]">
    <View class="w-44 bg-[#143c36] px-3 py-6 gap-2">
      <Text class="text-xl font-bold text-white px-3 mb-5">POD Studio</Text>
      {sections.map(section=><View role="button" class={tab()[0]===section[0]?"bg-[#296255] rounded-lg p-3":"p-3 rounded-lg hover:bg-[#214f46]"}
        onPress={()=>{tab.set(section);query.set("");select(null);}}>
        <Text class="text-white">{section[1]}</Text>
      </View>)}
      <View class="flex-1"/>
      <Action text="Cá nhân hóa" press={()=>open("/customize")}/>
      <Action text="Cài đặt" press={()=>open("/settings")}/>
    </View>
    <View class="flex-1 p-5 gap-4">
      <View class="flex-row items-center gap-3">
        <Text class="flex-1 text-2xl font-bold text-[#143c36]">{tab()[1]} · {rows().length}</Text>
        {tab()[0]==="designs" ? <Action text="Nhập ảnh" press={importDesign}/> : null}
        <Action text="Tải lại" press={()=>refresh(selected()?.id)}/>
        <Action text="Mở công cụ" press={()=>open("/"+tab()[2])}/>
      </View>
      {message() ? <Text class="text-[#98412c]">{message()}</Text> : null}
      <Input testID="search" class="bg-white rounded-lg px-4 h-11 text-[#143c36]" placeholder="Tìm theo tên, chất liệu hoặc trạng thái" value={query()} onChange={e=>query.set(e.value)}/>
      <View class="flex-1 flex-row gap-4">
        <View class="flex-1 gap-3">
        <List class="flex-1" each={rows()} keyExtractor={row=>row.id} contentClass="gap-2">
          {row=><View role="button" onPress={()=>select(row())} class={selected()?.id===row().id?"p-4 rounded-lg bg-[#d2eae1]":"p-4 rounded-lg bg-white hover:bg-[#e4efe9]"}>
            <Text class="font-semibold text-[#143c36]">{label(row())}</Text>
            <Text class="text-sm text-[#52706a]">{row().kind || row().id}  ·  {row().status || ""}</Text>
          </View>}
        </List>
        {preview() && tab()[0]==="products" ? <Image testID="preview" class="w-full flex-1 rounded-xl bg-white" src={preview()} style={{objectFit:"contain"}}/> : null}
        </View>
        <Scroll class="flex-1 bg-white rounded-xl" contentClass="p-5 gap-3">
          {selected() ? <>
            <Text class="text-xl font-bold text-[#143c36]">{label(selected()!)}</Text>
            {["designs","mockups"].includes(tab()[0]) && selected()?.imageUrl?.startsWith("/assets/") ?
              <Image class="w-full h-52" src={origin+selected()!.imageUrl} style={{objectFit:"contain"}}/> : null}
            <Text class="text-[#46645c]">{selected()?.material || selected()?.kind || selected()?.status || ""}</Text>
            {tab()[0]==="designs" && <Action text="Chọn thiết kế" press={()=>{
              design.set(selected()); tab.set(sections[0]); query.set(""); select(null);
            }}/>}
            {tab()[0]==="products" && <>
              <Input class="h-10 px-3 rounded-lg bg-[#eff3ef] text-[#143c36]" value={title()} onChange={e=>title.set(e.value)}/>
              <Text class="text-[#143c36]">Nền mockup · mã HEX</Text>
              <Input class="h-10 px-3 rounded-lg bg-[#eff3ef] text-[#143c36]" value={background()} onChange={e=>{requestNumber++;background.set(e.value);preview.set("");}}/>
              <View class="flex-row gap-2">
                <Action text="Mặt trước" press={()=>{side.set("front");render(false);}}/>
                <Action text="Mặt sau" press={()=>{side.set("back");render(false);}}/>
              </View>
              {editable() ? <>
                <Text class="text-[#143c36]">Vị trí hình in mặt trước</Text>
                <View class="flex-row flex-wrap gap-2">
                  <Action text="←" press={()=>transform(-.02,0)}/><Action text="→" press={()=>transform(.02,0)}/>
                  <Action text="↑" press={()=>transform(0,-.02)}/><Action text="↓" press={()=>transform(0,.02)}/>
                  <Action text="−" press={()=>transform(0,0,.95)}/><Action text="+" press={()=>transform(0,0,1.05)}/>
                  <Action text="Xoay 5°" press={()=>transform(0,0,1,5)}/>
                  <Action text="Đặt lại" press={()=>{placement.set(null);render(false);}}/>
                </View>
              </> : null}
              <Action text="Xuất WebP" press={()=>render(true)}/>
              {selected()?.catalog ? <Action text="Lưu bản nháp" press={updateProduct}/> : null}
            </>}
            {tab()[0]==="productTypes" && <>
              {design() && selected()?.status==="ready" ? <Action text={"Tạo sản phẩm · "+label(design()!)} press={apply}/> : null}
              <Text class="text-[#143c36]">{selected()?.description}</Text>
              <Text class="font-semibold text-[#143c36]">Vùng in</Text>
              {selected()?.surfaces?.map(s=><Text class="text-[#46645c]">{s.name} · {s.widthMm} × {s.heightMm} mm · {s.dpi} dpi</Text>)}
              <Text class="font-semibold text-[#143c36]">Màu sắc</Text>
              <View class="flex-row flex-wrap gap-2">{selected()?.colors?.map(c=><View class="flex-row items-center gap-1"><View class="w-4 h-4 rounded-full border border-gray-300" style={{backgroundColor:c.hex}}/><Text class="text-[#46645c]">{c.name}</Text></View>)}</View>
              <Text class="text-[#46645c]">{selected()?.sizes?.map(s=>s.name+" · "+s.price+" "+selected()?.currency).join("   ")}</Text>
              <Input class="h-10 px-3 rounded-lg bg-[#eff3ef] text-[#143c36]" value={title()} onChange={e=>title.set(e.value)}/>
              <View class="flex-row gap-2"><Action text="Lưu tên" press={()=>save(false)}/><Action text="Nhân bản" press={()=>save(true)}/></View>
              <Action text="Áp dụng thiết kế" press={()=>open("/designs/select/apply?type="+encodeURIComponent(selected()!.id))}/>
            </>}
            <Action text="Mở chi tiết" press={()=>open("/"+tab()[2]+(["productTypes","products","designs"].includes(tab()[0])?"/"+encodeURIComponent(selected()!.id)+(tab()[0]==="designs"?"/apply":""):""))}/>
          </> : <Text class="text-[#52706a]">{rows().length ? "Chọn một mục để xem chi tiết." : "Không có mục phù hợp."}</Text>}
        </Scroll>
      </View>
    </View>
  </View>;
}
