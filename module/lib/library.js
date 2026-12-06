'use strict';
// The case library: case types (with their fields and in-house steps), field lists,
// shades and material categories. Copied from the Hostinger app (index.html, "case
// details library") so both look and work the same until the switch; the office's own
// changes come from Settings and the import (lib/store.js settings override these).

const SHADES=["BL1","BL2","BL3","BL4","OM1","OM2","OM3","A1","A2","A3","A3.5","A4","B1","B2","B3","B4","C1","C2","C3","C4","D2","D3","D4"];
const FIELDS={
  shade:{label:"Shade",list:SHADES,ph:"e.g. A2"},
  material:{label:"Material",list:["e.max CAD","Zirconia","Celtra Duo","Empress CAD","Telio CAD (PMMA)","SprintRay Ceramic Crown","SprintRay C&B","NightGuard Flex","NightGuard Firm","Die & Model","Surgical guide resin","Denture base","Denture teeth","Flexible base"]},
  arch:{label:"Arch",opts:["Upper","Lower","Both"]},
  implantSystem:{label:"Implant system",list:["Blue Sky Bio","Nobel Biocare","Straumann BLT","Straumann TLX","Neodent","Zimmer Biomet","BioHorizons","Hiossen","MIS","Megagen","Dentium","Implant Direct"]},
  implantDia:{label:"Implant diameter (mm)",num:true},
  implantLen:{label:"Implant length (mm)",num:true},
  tibase:{label:"Ti-base size",ph:"e.g. NP 3.5 · GH 1.0 · post 4.0"},
  gumShade:{label:"Gingival shade",list:["Original pink","Light pink","Dark pink","Reddish pink"]},
  mold:{label:"Tooth mold",ph:"e.g. A5 / 32L"},
  sleeve:{label:"Guide sleeve / drill kit",ph:"e.g. 5.0 mm sleeve, Straumann kit"}
};
const GROUPS=["Crown & bridge","Implant","Printed appliances","Dentures & partials","Smile design","Other"];
const DEFAULT_TYPES=[
  {id:"crown",name:"Crown (CEREC)",group:"Crown & bridge",fields:["shade","material"],steps:["Scan / prep scan","Design","Mill","Crystallize / sinter","Stain & glaze","QC / fit check"]},
  {id:"bridge",name:"Bridge",group:"Crown & bridge",fields:["shade","material"],steps:["Scan","Design","Mill","Crystallize / sinter","Stain & glaze","QC / fit check"]},
  {id:"temp",name:"Printed temporary (C&B)",group:"Crown & bridge",fields:["shade","material"],steps:["Scan","Design","Print","Wash & cure","Characterize / polish"]},
  {id:"impcrown",name:"Implant crown (Ti-base)",group:"Implant",fields:["shade","material","implantSystem","implantDia","implantLen","tibase"],steps:["Scan body scan","Ti-base on hand","Design","Mill","Crystallize / sinter","Stain & glaze","Bond to Ti-base","Clean & sterilize"]},
  {id:"abut",name:"Custom abutment (Ti-base)",group:"Implant",fields:["material","implantSystem","implantDia","implantLen","tibase"],steps:["Scan body scan","Ti-base on hand","Design abutment","Mill","Sinter / finish","Bond to Ti-base","Clean & sterilize"]},
  {id:"guide",name:"Implant plan & surgical guide",group:"Implant",fields:["implantSystem","implantDia","implantLen","sleeve"],steps:["CBCT taken","Intraoral scan","Merge & plan implant","Doctor approved plan","Design guide","Print guide","Wash & cure","Sleeve placed / fit checked","Disinfect & bag","Ready for surgery"]},
  {id:"healret",name:"Healing retainer (temporary smile)",group:"Implant",fields:["arch","shade","material"],steps:["Scan","Design","Print","Wash & cure","Polish"]},
  {id:"nightguard",name:"Night guard",group:"Printed appliances",fields:["arch","material"],steps:["Scan","Design","Print","Wash & cure","Polish"]},
  {id:"retainer",name:"Retainer",group:"Printed appliances",fields:["arch","material"],steps:["Scan","Design","Print","Wash & cure","Polish"]},
  {id:"model",name:"Printed model",group:"Printed appliances",fields:["arch","material"],steps:["Scan","Print","Wash & cure","Trimmed & labeled"]},
  {id:"partial",name:"Flexible partial denture",group:"Dentures & partials",fields:["arch","shade","gumShade"],steps:["Scan / impression","Bite record","Design","Print base & teeth","Wash & cure","Bond teeth","Finish & polish","Try-in / fit check"]},
  {id:"fulldenture",name:"Full denture",group:"Dentures & partials",fields:["arch","shade","gumShade","mold"],steps:["Final scan / impression","Bite & VDO record","Design","Print try-in","Patient approved try-in","Print final base & teeth","Bond teeth","Cure & polish"]},
  {id:"immdenture",name:"Immediate denture",group:"Dentures & partials",fields:["arch","shade","gumShade","mold"],steps:["Scan / impression","Bite record","Design (teeth to be extracted removed)","Print base & teeth","Bond teeth","Cure & polish","Ready for extraction day"]},
  {id:"smiledesign",name:"Smile design",group:"Smile design",fields:["shade"],steps:["Photos","Scan","Smile design","Doctor reviewed","Patient approved"]},
  {id:"mockup",name:"Smile mock-up / try-in",group:"Smile design",fields:["shade","material"],steps:["Photos & scan","Smile design","Print mock-up","Wash & cure","Try-in done","Patient approved"]},
  {id:"other",name:"Other",group:"Other",fields:["shade","material"],steps:["Scan","Design","Fabricate","QC"]}
];
/* material categories: each case type only offers the categories it uses, and fills in its default material */
const DEFAULT_MATCATS=[
  {id:"ceramic",name:"CEREC blocks",items:["IPS e.max CAD HT","Ivoclar Tetric CAD MT","CEREC MTL Zirconia Mono","CEREC MTL Zirconia Medi","Cercon 4D Mono","Cercon 4D Medi","Cercon 4D Abutment","Katana Zirconia ONE Crown","Katana Zirconia ONE Bridge","Katana Zirconia ONE Speed"]},
  {id:"print",name:"3D printing resin",items:["SprintRay Apex Teeth","SprintRay Apex Base – Original Pink","SprintRay Apex Flex Partial Base","SprintRay NightGuard Flex 2","SprintRay Retainer","SprintRay Try-In 2","SprintRay Die and Model 2 – Tan","SprintRay Study Model White 2"]},
  {id:"pmma",name:"Milled temporary",items:["Telio CAD (PMMA)"]}];
const DEF_MAT={crown:[["ceramic"],"IPS e.max CAD HT"],bridge:[["ceramic"],"Katana Zirconia ONE Bridge"],temp:[["print","pmma"],""],impcrown:[["ceramic"],"CEREC MTL Zirconia Mono"],abut:[["ceramic"],"Cercon 4D Abutment"],
  healret:[["print"],""],nightguard:[["print"],"SprintRay NightGuard Flex 2"],retainer:[["print"],"SprintRay Retainer"],model:[["print"],"SprintRay Die and Model 2 – Tan"],mockup:[["print"],"SprintRay Try-In 2"],other:[[],""]};
const DEFAULT_OUT=["Rx & scans sent to lab","Shipped / uploaded","Lab confirmed received","Back in office","Checked & ready to deliver"];

module.exports = { SHADES, FIELDS, GROUPS, DEFAULT_TYPES, DEFAULT_MATCATS, DEF_MAT, DEFAULT_OUT };
