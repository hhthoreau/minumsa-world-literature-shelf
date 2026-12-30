import catalog from "./artwork-catalog.json";
import munhakCatalog from "./munhakdongne-artwork-catalog.json";
const ORIGIN = "https://hhthoreau.github.io";
const API = "https://apis.yes24.com/v1/goods/itemList";
const normalize = s => String(s || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const cutTitle = s => String(s||"").replace(/\s*\(민음사 세계문학전집[^)]*\)\s*$/i,"").replace(/\s*\[민음사 세계문학전집[^\]]*\]\s*$/i,"");
function httpsURL(s, hosts) { try { const u=new URL(s);return u.protocol==="https:"&&hosts.includes(u.hostname)&&!u.username&&!u.password?u.href:null; } catch {return null;} }
function matchBook(book,items,publisher="민음사") {
  const title=normalize(book.title);
  const author=normalize(book.author);
  const valid=items.filter(x=>{
    if (normalize(x.publisher)!==normalize(publisher) || String(x.goodsType||"").includes("전자책") || !/^97[89]\d{10}$/.test(String(x.isbn13))) return false;
    if(book.isbn) return String(x.isbn13)===book.isbn;
    const titleMatches=normalize(cutTitle(x.title))===title;
    const authorMatches=author&&normalize(x.author).includes(author);
    const seriesMatches=(x.series||[]).some(y=>normalize(y.seriesName).includes("민음사세계문학전집")||normalize(y.seriesName)==="세계문학전집");
    // Require exact title, publisher, author and verified series. Never silently choose a special edition or guessed match.
    return titleMatches && authorMatches && seriesMatches;
  });
  const unique=[...new Map(valid.map(x=>[String(x.isbn13),x])).values()];
  return unique.length===1?unique[0]:null;
}
function response(data,status=200,seconds=0) {return new Response(JSON.stringify(data),{status,headers:{
  "content-type":"application/json; charset=utf-8","Access-Control-Allow-Origin":ORIGIN,
  "Access-Control-Allow-Methods":"GET, OPTIONS","Vary":"Origin",
  "Cache-Control":seconds?"public, max-age="+seconds:"no-store","X-Content-Type-Options":"nosniff"
}})}
async function fetchArtwork(book,id,key,publisher="민음사") {
  const q=new URL(API); q.searchParams.set("query",book.isbn||book.title+" "+book.author+" "+publisher);
  q.searchParams.set("category","BOOK");q.searchParams.set("detail","Y");q.searchParams.set("pageSize","30");
  const result=await fetch(q,{headers:{"X-Api-Key":key,"Accept":"application/json"},signal:AbortSignal.timeout(10000)});
  if(result.status===404)return null;
  if(!result.ok)throw new Error(result.status===429?"quota":"upstream");
  const payload=await result.json();
  if(!payload.success||!Array.isArray(payload.data?.items))throw new Error("upstream");
  const match=matchBook(book,payload.data.items,publisher);if(!match)return null;
  const link=httpsURL(match.link,["www.yes24.com","yes24.com"]);
  if(!link)return null;
  const image=v=>httpsURL(v,["image.yes24.com"]);
  return {id,isbn:match.isbn13,link,images:{front:image(match.cover),spine:image(match.sideCover),back:image(match.backCover)}};
}
export default {async fetch(request,env,ctx) {
  const url=new URL(request.url);
  if(request.headers.get("Origin")!==ORIGIN)return response({error:"origin not allowed"},403);
  if(request.method==="OPTIONS")return response({},200);
  if(request.method!=="GET")return response({error:"method not allowed"},405);
  if(url.pathname==="/api/health")return response({service:"minumsa-artwork",configured:Boolean(env.YES24_API_KEY),rateLimit:Boolean(env.ART_RATE_LIMIT)});
  if(url.pathname==="/api/munhakdongne/health")return response({service:"munhakdongne-artwork",configured:Boolean(env.YES24_API_KEY),rateLimit:Boolean(env.ART_RATE_LIMIT)});
  // Series-specific paths preserve the original Minumsa API and its cache keys.
  const m=url.pathname.match(/^\/api\/(munhakdongne\/)?art\/(\d{1,3})$/);
  const isMunhak=Boolean(m?.[1]), selectedCatalog=isMunhak?munhakCatalog:catalog;
  if(!m || !Object.hasOwn(selectedCatalog,Number(m[2])))return response({error:"unknown volume"},404);
  if(!env.YES24_API_KEY)return response({error:"API key not configured"},503);
  // A public endpoint accepts only known volumes, never arbitrary searches. Throttle by IP.
  if(!env.ART_RATE_LIMIT)return response({error:"rate limiter not configured"},503);
  const allowance=await env.ART_RATE_LIMIT.limit({key:request.headers.get("CF-Connecting-IP")||"unknown"});
  if(!allowance.success)return response({error:"rate limited"},429);
  const id=Number(m[2]),book=selectedCatalog[id];
  // Brief, display-only caching. No permanent storage or export of API data.
  const cacheKey=new Request(url.origin+(isMunhak?"/api/munhakdongne/art/":"/api/art/")+id);
  const cache=caches.default,hit=await cache.match(cacheKey);
  if(hit)return hit;
  try {
    const art=await fetchArtwork(book,id,env.YES24_API_KEY,isMunhak?"문학동네":"민음사");
    const out=art?response(art,200,3600):response({id,error:"edition not verified"},404,600);
    ctx.waitUntil(cache.put(cacheKey,out.clone()).catch(()=>{}));
    return out;
  } catch(e) {
    return response({error:e.message==="quota"?"provider quota exceeded":"provider unavailable"},e.message==="quota"?429:502);
  }
}};
export {matchBook,normalize,httpsURL};
