/* Uji jalan-maju: setiap hari, pakai hanya data sebelum hari itu, lalu bandingkan dengan yang benar-benar terjadi. */
const E=require('../engine.js'),M=require('../model.js'),R=require('./data.js');
const {avg}=E, K=Object.keys(R), BF={SI:1,SOLUSDC:.04,ZECSOL:.1,ZCAT:.8,STONK:.2,CLAUDIA:.75,ORE:.2,FIGHT:.2,DOGE:.25,SOLHYPE:.04}, BS={SI:100,SOLUSDC:4,ZECSOL:10,ZCAT:80,STONK:20,CLAUDIA:50,ORE:20,FIGHT:20,DOGE:25,SOLHYPE:4};
K.forEach(k=>R[k].c.forEach((c,i)=>{c.t=i+72-R[k].c.length}));
const solAt=new Map(R.SOLUSDC.c.map(c=>[c.t,c.close]));
function pool(k,daily){const p=R[k];return{addr:k+'xxxxxxxx',feeEff:p.fee,feeBase:BF[k],daily,s:{addr:k,tvl:p.tvl,vol:daily.length?daily[daily.length-1].volume:0,fee:p.fee,binStep:BS[k],age:p.age,established:!!p.est,mint:true,freeze:true,top10:25,measure:p.base?'base':'quote',usdq:!!p.usdq,sigma:5}}}
function ls(X,y,l2){const n=X[0].length+1,A=Array.from({length:n},()=>new Array(n+1).fill(0));X.forEach((x,r)=>{const v=[1,...x];for(let i=0;i<n;i++){for(let j=0;j<n;j++)A[i][j]+=v[i]*v[j];A[i][n]+=v[i]*y[r]}});for(let i=1;i<n;i++)A[i][i]+=l2*X.length;for(let i=0;i<n;i++){let m=i;for(let j=i+1;j<n;j++)if(Math.abs(A[j][i])>Math.abs(A[m][i]))m=j;[A[i],A[m]]=[A[m],A[i]];for(let j=0;j<n;j++)if(j!==i){const f=A[j][i]/A[i][i];for(let q=i;q<=n;q++)A[j][q]-=f*A[i][q]}}return A.map((r,i)=>r[n]/r[i])}
const MINV=50000, T0=22;
function fit(skip){const co={};for(const H of M.HS){const Xv=[],yv=[],Xq=[],yq=[];for(const k of K){if(k===skip)continue;const c=R[k].c;for(let t=T0;t+H<=c.length;t++){if(c[t-1].volume<MINV)continue;const f=M.features(c.slice(0,t)),w=c.slice(t,t+H);Xv.push(f.v);yv.push(Math.log(avg(w.map(M.vol))));Xq.push(f.q);yq.push(Math.log(avg(w.map(M.pvar))))}}
 const b=ls(Xv,yv,.02),c=ls(Xq,yq,.02),c0=c,p=(b,x)=>b[0]+x.reduce((s,v,i)=>s+v*b[i+1],0),ev=yv.map((y,i)=>y-p(b,Xv[i])),eq=yq.map((y,i)=>y-p(c,Xq[i])),sd=a=>Math.sqrt(avg(a.map(x=>x*x)));
 const el=Math.max(0,avg(ev.map((e,i)=>e*eq[i]))/avg(eq.map(x=>x*x)))*2;           // elastisitas terhadap log-sigma (u = 0.5*eq)
 const resid=sd(ev.map((e,i)=>e-el/2*eq[i]));
 // gerak bersih H hari lebih kecil dari yang tersirat high-low harian (harga bolak-balik): skala supaya rentang 80% benar-benar berisi 80%
 const z=[];for(const k of K){if(k===skip)continue;const c=R[k].c;for(let t=T0;t+H<=c.length;t++){if(c[t-1].volume<MINV)continue;const f=M.features(c.slice(0,t));z.push(Math.abs(Math.log(c[t+H-1].close/c[t-1].close))/Math.sqrt(H)/Math.exp(.5*p(c0,f.q)))}}z.sort((a,b)=>a-b);const vr=z[Math.floor(.8*z.length)]/1.32;
 co[H]={vr:+vr.toFixed(3),b:b.map(x=>+x.toFixed(4)),c:c.map(x=>+x.toFixed(4)),sq:+sd(eq).toFixed(3),sv:+resid.toFixed(3),el:+el.toFixed(3),sc:SC};}return co}
const SC=0.6;
/* node uji/uji.js      -> cek model
   node uji/uji.js fit  -> cetak ulang koefisien untuk ditempel ke COEF di model.js */
if(process.argv[2]==='fit'){console.log(JSON.stringify(fit(null)));process.exit()}
const assert=require('assert'),coef={};for(const k of K)coef[k]=fit(k);            // tiap pool dinilai dengan koefisien yang tidak pernah melihatnya
assert.deepStrictEqual(M.COEF,JSON.parse(JSON.stringify(fit(null))),'COEF di model.js beda dengan data');
let sp=[],inR=0,n=0;const H=7;
for(const k of K){const c=R[k].c;for(let t=30;t+H<=c.length;t++){if(c[t-1].volume<MINV)continue;const d=c.slice(0,t),fc=M.forecast(d,H,null,coef[k]),nyata=avg(c.slice(t,t+H).map(M.vol));
 if(c[t-1].volume>2*Math.exp(avg(d.slice(-7).map(x=>Math.log(M.vol(x))))))sp.push([Math.log(fc.vol/nyata),Math.log(c[t-1].volume/nyata)]);
 const r=Math.abs(Math.log(c[t+H-1].close/c[t-1].close)),ps=M.makePaths(fc,H,300,t,false,0),e=[];for(let i=0;i<300;i++)e.push(Math.abs(ps.lp[(i+1)*ps.T-1]));e.sort((a,b)=>a-b);n++;if(r<=e[240])inR++}}
const med=a=>a.slice().sort((x,y)=>x-y)[a.length>>1],rasio=i=>Math.exp(med(sp.map(x=>x[i]))),galat=i=>Math.exp(med(sp.map(x=>Math.abs(x[i]))));
console.log('saat volume melonjak ('+sp.length+' kejadian): perkiraan/nyata model x'+rasio(0).toFixed(2)+', angka 24 jam x'+rasio(1).toFixed(2)+' | meleset tipikal model x'+galat(0).toFixed(2)+', angka 24 jam x'+galat(1).toFixed(2)+' | rentang 80% berisi '+(100*inR/n).toFixed(0)+'%');
assert(rasio(0)>.7&&rasio(0)<1.4&&rasio(1)>1.4,'model tidak boleh ikut melebihkan volume saat lonjakan');assert(inR/n>.72&&inR/n<.9,'rentang harga tidak terkalibrasi');
// posisi: harga tetap + tanpa fee = hanya biaya; bid-ask di atas rentang = utuh
const P=pool('SI',R.SI.c);P.W=1;const flat=[{high:1,low:1,close:1,volume:0}];
assert(Math.abs(M.realize(P,M.mkPlan('bidask',20),flat,1,1,null))<1e-3);assert(M.realize(P,M.mkPlan('spot',20),flat,1,1,null)<0);assert(M.realize(P,M.mkPlan('spot',20),[{high:1,low:.5,close:.5,volume:0}],1,1,null)<-.3);
console.log('semua cek lulus');
