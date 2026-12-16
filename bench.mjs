import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
const app = JSON.parse(readFileSync("app.json","utf8"));
const categories = Array.from({length:20},(_,i)=>({id:"c"+i,label:"Categoría "+i}));
const products = Array.from({length:200},(_,i)=>({
  id:"p"+i, name:["Lomito árabe","Jugo de piña","Sopa paraguaya"][i%3]+" "+i,
  category:"c"+(i%20), price:8000+i*100, available:i%11!==0
}));
mkdirSync("bench",{recursive:true});
for(const [name,value] of Object.entries({app,menu:{categories,products}}))
  writeFileSync("bench/"+name+".json",JSON.stringify(value,null,2)+"\n");
