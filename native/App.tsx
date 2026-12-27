import { mount } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Workspace } from "./Workspace";
mount(() => {
  currentWindow().setBounds({size:{width:1140,height:760}});
  return <Workspace/>;
});
