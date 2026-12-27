import { cleanup, mount, signal, Text, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { spawn } from "process";
import { Workspace, connect } from "./Workspace";

mount(() => {
  const window=currentWindow();
  window.set({title:"POD Studio"});
  window.setBounds({size:{width:1140,height:760}});
  const ready=signal(false);
  const error=signal("Đang mở dữ liệu…");
  try {
    const child=spawn("asset:/service/node.exe", ["asset:/service/desktop/server.mjs"], {lines:true,stdin:"pipe"});
    child.on("stdout",line=>{
      if (!line.startsWith("POD_READY ")) return;
      const {origin,session,resume}=JSON.parse(line.slice(10));
      connect(origin,session,resume);
      ready.set(true);
    });
    child.on("exit",()=>{
      ready.set(false);
      error.set("Không thể mở dữ liệu. Đóng phiên POD Studio khác và khởi động lại.");
    });
    cleanup(()=>child.end());
  } catch(e) {error.set(String(e));}
  return <View class="flex-1 bg-white">{ready() ? <Workspace/> : <Text class="p-6 text-[#143c36]">{error()}</Text>}</View>;
});
