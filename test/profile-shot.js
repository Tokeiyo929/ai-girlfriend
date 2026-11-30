"use strict";
const path=require("path"); const fs=require("fs");
const Connection=require("miniprogram-automator/out/Connection").default; const MiniProgram=require("miniprogram-automator/out/MiniProgram").default;
(async()=>{const out=path.resolve(__dirname,"..","ci","output","uitest");fs.mkdirSync(out,{recursive:true});const m=new MiniProgram(await Connection.create("ws://127.0.0.1:9420"));try{await m.reLaunch("/pages/profile/profile");await (await m.currentPage()).waitFor(600);await m.screenshot({path:path.join(out,"profile-latest.png")});console.log("PROFILE_SHOT_SUCCESS")}finally{await m.disconnect()}})().catch(e=>{console.error("PROFILE_SHOT_FAIL",e.message);process.exit(1)})
