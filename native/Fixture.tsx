import { mount } from "nsh";
import { Workspace } from "./Workspace";
mount(() => <Workspace initial={{productTypes:[
  {id:"a",title:"Áo thun",kind:"tee",material:"Cotton",surfaces:[{name:"Front",widthMm:120,heightMm:150,dpi:300}]},
  {id:"b",title:"Cốc",kind:"mug"}
],products:[{id:"c",title:"Đơn mẫu"}]}}/>);
