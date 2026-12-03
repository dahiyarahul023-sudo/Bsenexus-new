import type { RequestHandler } from 'express';
import { resolveArtwork, type Artwork } from './publicCards.js';
import { ReadCache } from '../utils/readCache.js';

const cache=new ReadCache<Buffer>({maxEntries:96,ttlMs:()=>3600000});
const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export async function renderCard(art:Artwork) {
  const sharp=(await import('sharp')).default;
  const background=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">'+
    '<defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#101c32"/><stop offset="1" stop-color="#071522"/></linearGradient>'+
    '<pattern id="grid" width="50" height="50" patternUnits="userSpaceOnUse"><path d="M50 0H0V50" fill="none" stroke="#83a6c2" opacity=".13"/></pattern></defs>'+
    '<rect width="1200" height="630" fill="url(#bg)"/><rect width="1200" height="630" fill="url(#grid)"/>'+
    '<path d="M80 491H1120" stroke="#375063" stroke-width="2"/><rect x="80" y="69" width="8" height="34" rx="4" fill="#50e4b2"/></svg>');
  async function label(value:string,color:string,px:number,height:number,left:number,top:number,width=1036){
    const text='<span foreground="'+color+'">'+escape(value)+'</span>';
    const input=await sharp({text:{text,font:'DejaVu Sans Bold '+px,rgba:true,width,wrap:'word-char',spacing:6}})
      .resize({width,height,fit:'inside',withoutEnlargement:true}).png().toBuffer();
    return {input,left,top};
  }
  const layers=await Promise.all([
    label('BSE NEXUS','#59e3b4',33,36,105,69,400),
    label(({filing:'DISCLOSURE',company:'COMPANY',calendar:'CALENDAR'})[art.kind],'#b4cbd5',23,31,922,76,195),
    label(art.headline,'#ffffff',70,205,80,155),
    label(art.issuer,'#bcd5e4',40,78,80,386),
    label(art.foot,'#61e5ba',28,48,80,531),
  ]);
  return sharp(background).composite(layers).png({palette:true,quality:95}).toBuffer();
}

export function cardImageHandler(lookup:(id:string)=>Promise<any>):RequestHandler {
  return async (req,res)=>{
    const path=req.path;
    if(!/^\/share-card\/v1\/(filing|company|calendar)\/[^/]{1,250}\/[a-f0-9]{20}\.png$/.test(path)){
      res.sendStatus(404);return;
    }
    try{
      const png=await cache.get(path,async()=>{
        const art=await resolveArtwork(path,String(req.params.kind),String(req.params.id),lookup);
        if(!art)throw Error('Preview unavailable');
        return renderCard(art);
      });
      res.set('Cache-Control','public, max-age=31536000, immutable').type('png').send(png);
    }catch{
      // A missing revision or renderer failure must never permanently cache the generic card.
      res.set('Cache-Control','no-store').redirect(302,'/og-image.png');
    }
  };
}
