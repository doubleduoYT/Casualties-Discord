import { build } from "esbuild";
import { getQuickJS } from "quickjs-emscripten";
const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { Simulation } from "./src/core";
    import { ExperimentalBodyCondition } from "./src/core/experimental/limbs/condition";
    import { SkinSelection, mapTexture } from "./src/core/experimental/skins/manifest";
    import example from "./experiments/skin-mapping/example/skin.json";
    const skin = new SkinSelection();
    skin.select(example);
    const out = {};
    globalThis.run = kind => {
      const body = new ExperimentalBodyCondition(), survival = new Simulation();
      body.setPart("leftShin", { integrity: 0.5, pain: 0.75, bleed: 0.75, impairment: 0.5 });
      const iterations = kind === "validation" ? 1000 : 12000;
      const start = Date.now();
      for(let i=0;i<iterations;i++) {
        if (kind === "body") body.advance(1);
        else if (kind === "survival") survival.tick(1);
        else if (kind === "validation") skin.select(example);
        else mapTexture(skin.current.parts.head.base, i%2 ? "left":"right",0,0,0.3,out);
      }
      return { iterations, ms: (Date.now()-start) };
    };
  ` }, bundle:true, format:"iife", write:false, target:"es2023" });
const vm = (await getQuickJS()).newContext();
function read(handle) { try { return vm.dump(handle); } finally {handle.dispose();} }
const evalCode = s => read(vm.unwrapResult(vm.evalCode(s)));
try {
  evalCode(outputFiles[0].text);
  for(const name of ["body","survival","validation","map"]) {
    const launch = () => evalCode(`run(${JSON.stringify(name)})`);
    launch();
    const cases = Array.from({length:5},launch).sort((a,b)=>a.ms-b.ms);
    console.log(name,cases[2]);
  }
} finally {vm.dispose();}
