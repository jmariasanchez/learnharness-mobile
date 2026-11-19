/**
 * HTML document for rich content: markdown (markdown-it), LaTeX ($…$ and
 * $$…$$ via KaTeX), GitHub `> [!IMPORTANT]` callouts, and ```mermaid
 * diagrams (loaded lazily, only when a diagram is present). The page
 * reports its height to React Native so the WebView can size itself.
 */

const CDN = "https://cdn.jsdelivr.net/npm";
export const RENDERER_LIBS = {
	markdownIt: `${CDN}/markdown-it@15.0.3/dist/browser/markdown-it.umd.min.js`,
	katexJs: `${CDN}/katex@0.19.1/dist/katex.min.js`,
	katexCss: `${CDN}/katex@0.19.1/dist/katex.min.css`,
	mermaid: `${CDN}/mermaid@12.3.0/dist/mermaid.min.js`,
};

export interface RenderTheme {
	ink: string;
	muted: string;
	accent: string;
	codeBg: string;
	fontSize: number;
	serif: boolean;
}

/** Fast path: does this need the web renderer at all? */
export function needsRichRendering(text: string): boolean {
	return /[$`*_#|>\[\]\\]|^\s*[-+]\s|^\s*\d+\.\s|\n\n/m.test(text);
}

export function rendererHtml(markdown: string, theme: RenderTheme): string {
	const payload = JSON.stringify({ md: markdown }).replace(/</g, "\\u003c");
	const needsMath = /\$|\\\(|\\\[/.test(markdown);
	const needsMermaid = /```\s*mermaid/.test(markdown);
	const font = theme.serif
		? `"Iowan Old Style", "Palatino", Georgia, serif`
		: `-apple-system, system-ui, "Segoe UI", Roboto, sans-serif`;
	return `<!doctype html><html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
${needsMath ? `<link rel="stylesheet" href="${RENDERER_LIBS.katexCss}">` : ""}
<style>
html,body{margin:0;padding:0;background:transparent;-webkit-text-size-adjust:100%;}
body{font-family:${font};font-size:${theme.fontSize}px;line-height:1.55;color:${theme.ink};word-wrap:break-word;overflow-wrap:anywhere;}
#root>*:first-child{margin-top:0}#root>*:last-child{margin-bottom:0}
p{margin:0 0 .7em}
h1,h2,h3,h4{font-family:-apple-system,system-ui,sans-serif;line-height:1.25;margin:1.1em 0 .45em;letter-spacing:-.01em}
h1{font-size:1.3em}h2{font-size:1.15em}h3{font-size:1.03em}h4{font-size:1em;color:${theme.muted}}
a{color:${theme.accent}}
ul,ol{padding-left:1.3em;margin:0 0 .7em}li{margin:.15em 0}
code{font-family:ui-monospace,Menlo,monospace;font-size:.86em;background:${theme.codeBg};padding:.1em .3em;border-radius:4px}
pre{background:${theme.codeBg};padding:10px 12px;border-radius:8px;overflow-x:auto;margin:0 0 .8em}
pre code{background:none;padding:0;font-size:.82em}
blockquote{margin:0 0 .8em;padding:.1em 0 .1em .9em;border-left:3px solid ${theme.muted}55;color:${theme.muted}}
blockquote.callout{border:1.5px solid ${theme.accent};border-radius:10px;padding:.6em .9em;color:${theme.ink};background:${theme.accent}0d}
blockquote.callout .callout-label{font-family:-apple-system,system-ui,sans-serif;font-size:.72em;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${theme.accent};margin-bottom:.25em}
table{border-collapse:collapse;margin:0 0 .8em;font-size:.92em;display:block;overflow-x:auto;max-width:100%}
th,td{border:1px solid ${theme.muted}44;padding:.3em .55em;text-align:left;vertical-align:top}
th{background:${theme.codeBg}}
hr{border:0;border-top:1px solid ${theme.muted}33;margin:1em 0}
.katex-display{margin:.6em 0;overflow-x:auto;overflow-y:hidden;padding:.15em 0}
.katex{font-size:1.04em}
.mermaid{margin:.4em 0 .8em;text-align:center;overflow-x:auto}
.mermaid svg{max-width:100%;height:auto}
.mermaid-error{font-family:ui-monospace,Menlo,monospace;font-size:.8em;white-space:pre-wrap;color:${theme.muted}}
</style>
<script>
// Display-only surface: never let library code (mermaid measures text in
// temporary nodes) take first responder from the native composer.
HTMLElement.prototype.focus=function(){};SVGElement.prototype.focus=function(){};
</script>
<script src="${RENDERER_LIBS.markdownIt}"></script>
${needsMath ? `<script src="${RENDERER_LIBS.katexJs}"></script>` : ""}
</head><body><div id="root"></div>
<script>
(function(){
var DATA=${payload};
function post(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(o))}catch(e){}}
window.onerror=function(m){post({type:"log",message:String(m)})};
function esc(s){return s.replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function report(){var h=Math.ceil(document.getElementById("root").getBoundingClientRect().height);post({type:"height",height:h})}
// WebKit sizes mermaid's width=100% + inline max-width SVG unreliably; pin both
// dimensions from the viewBox so the reported height is exact.
function fitSvg(el){
  var svg=el.querySelector("svg");if(!svg)return;
  var vb=(svg.getAttribute("viewBox")||"").split(/[\s,]+/).map(Number);
  if(vb.length!==4||!vb[2]||!vb[3])return;
  var w=Math.min(vb[2],el.clientWidth||vb[2]);
  svg.removeAttribute("style");svg.removeAttribute("width");svg.removeAttribute("height");
  svg.style.width=w+"px";svg.style.height=(w*vb[3]/vb[2])+"px";svg.style.display="block";svg.style.margin="0 auto";
}
var math=[];
function protectMath(src){
  // Leave code untouched: split on fenced blocks and inline code.
  var parts=src.split(/(\`\`\`[\\s\\S]*?\`\`\`|\`[^\`\\n]+\`)/g);
  for(var i=0;i<parts.length;i+=2){
    parts[i]=parts[i]
      .replace(/\\$\\$([\\s\\S]+?)\\$\\$/g,function(_,t){math.push({t:t,d:true});return "@@MATH"+(math.length-1)+"@@"})
      .replace(/\\\\\\[([\\s\\S]+?)\\\\\\]/g,function(_,t){math.push({t:t,d:true});return "@@MATH"+(math.length-1)+"@@"})
      .replace(/\\\\\\(([\\s\\S]+?)\\\\\\)/g,function(_,t){math.push({t:t,d:false});return "@@MATH"+(math.length-1)+"@@"})
      .replace(/(^|[^\\\\$])\\$(?!\\s)([^$\\n]+?)(?<!\\s)\\$(?!\\d)/g,function(_,pre,t){math.push({t:t,d:false});return pre+"@@MATH"+(math.length-1)+"@@"});
  }
  return parts.join("");
}
function renderMath(html){
  return html.replace(/@@MATH(\\d+)@@/g,function(_,n){
    var m=math[+n];if(!m)return "";
    if(!window.katex)return esc(m.d?"$$"+m.t+"$$":"$"+m.t+"$");
    try{return katex.renderToString(m.t,{displayMode:m.d,throwOnError:false,strict:"ignore",trust:false})}
    catch(e){return esc(m.t)}
  });
}
function render(){
  var root=document.getElementById("root");
  if(!window.markdownit){root.style.whiteSpace="pre-wrap";root.textContent=DATA.md;report();return}
  var md=window.markdownit({html:false,linkify:true,breaks:false,typographer:false});
  var fence=md.renderer.rules.fence;
  md.renderer.rules.fence=function(tokens,idx,opts,env,self){
    var t=tokens[idx];
    if((t.info||"").trim().toLowerCase()==="mermaid")return '<div class="mermaid-src" data-src="'+esc(t.content)+'"></div>';
    return fence(tokens,idx,opts,env,self);
  };
  root.innerHTML=renderMath(md.render(protectMath(DATA.md)));
  // > [!IMPORTANT] callouts
  Array.prototype.forEach.call(root.querySelectorAll("blockquote"),function(bq){
    var p=bq.querySelector("p");if(!p)return;
    var m=p.innerHTML.match(/^\\s*\\[!(IMPORTANT|NOTE|TIP|WARNING|CAUTION)\\]\\s*(<br>)?/i);
    if(!m)return;
    p.innerHTML=p.innerHTML.slice(m[0].length);
    bq.classList.add("callout");
    var label=document.createElement("div");label.className="callout-label";label.textContent=m[1].toLowerCase();
    bq.insertBefore(label,bq.firstChild);
  });
  Array.prototype.forEach.call(root.querySelectorAll("a"),function(a){a.addEventListener("click",function(e){e.preventDefault();post({type:"link",href:a.getAttribute("href")})})});
  report();
  var diagrams=root.querySelectorAll(".mermaid-src");
  if(diagrams.length){
    var s=document.createElement("script");s.src=${JSON.stringify(RENDERER_LIBS.mermaid)};
    s.onload=function(){
      try{mermaid.initialize({startOnLoad:false,securityLevel:"strict",theme:"neutral",flowchart:{useMaxWidth:true,htmlLabels:true}})}catch(e){}
      var n=0;
      Array.prototype.forEach.call(diagrams,function(el){
        var src=el.getAttribute("data-src");var id="mmd"+(n++);
        mermaid.render(id,src).then(function(r){el.className="mermaid";el.innerHTML=r.svg;fitSvg(el);report()})
          .catch(function(){el.className="mermaid-error";el.textContent=src;report()});
      });
    };
    s.onerror=function(){Array.prototype.forEach.call(diagrams,function(el){el.className="mermaid-error";el.textContent=el.getAttribute("data-src")});report()};
    document.head.appendChild(s);
  }
}
if(window.ResizeObserver){new ResizeObserver(report).observe(document.getElementById("root"))}
window.addEventListener("load",report);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(report);
render();
setTimeout(report,250);setTimeout(report,1200);
})();
</script></body></html>`;
}
