// Spoken Hindi / English numbers to digits: "saat sau saat", "सात सौ सात", "seven zero seven", "seven hundred seven" -> 707.
const ROMAN = ('shunya ek do teen chaar paanch chhe saat aath nau das gyarah barah terah chaudah pandrah solah satrah atharah unnees bees ikkees bais teis chaubis pachees chhabbees sattais atthais untees tees ' +
  'ikattis battis taintis chauntis paintis chhattis saintis adtis untalis chalis iktalis bayalis taintalis chavalis paintalis chhiyalis saintalis adtalis unchas pachas ' +
  'ikyavan bavan tirpan chauvan pachpan chhappan sattavan atthavan unsath saath iksath basath tirsath chausath painsath chhiyasath sarsath adsath unhattar sattar ' +
  'ikhattar bahattar tihattar chauhattar pachhattar chhihattar satattar athhattar unasi assi ikyasi bayasi tirasi chaurasi pachasi chhiyasi sattasi atthasi navasi nabbe ' +
  'ikyanve banve tiranve chauranve pachanve chhiyanve sattanve atthanve ninyanve').split(' ');
const DEVA = ('शून्य एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस ' +
  'इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास ' +
  'इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर ' +
  'इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे ' +
  'इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split(' ');
const WORDS = new Map();
ROMAN.forEach((w, i) => WORDS.set(w, i));
DEVA.forEach((w, i) => WORDS.set(w, i));
Object.entries({ char: 4, panch: 5, chah: 6, chhah: 6, sat: 7, 'पाँच': 5, 'छः': 6, 'छे': 6, pachis: 25, pachpann: 55 }).forEach(([w, n]) => WORDS.set(w, n));
'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').forEach((w, i) => WORDS.set(w, i));
'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').forEach((w, i) => WORDS.set(w, (i + 2) * 10));
const HUNDRED = new Set(['sau', 'so', 'hundred', 'सौ']);
const THOUSAND = new Set(['hazaar', 'hazar', 'thousand', 'हज़ार', 'हजार']);

const clean = (w) => w.toLowerCase().replace(/^[^\p{L}\p{M}\p{N}₹]+|[^\p{L}\p{M}\p{N}₹]+$/gu, '');
const valueOf = (w) => (/^\d+$/.test(w) ? Number(w) : WORDS.has(w) ? WORDS.get(w) : null);

// Returns the text as lower-case tokens with each run of number words replaced by one number.
function tokens(text) {
  const raw = String(text || '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).split(/\s+/).map(clean).filter(Boolean);
  const out = [];
  let i = 0;
  while (i < raw.length) {
    let v = valueOf(raw[i]);
    const starts = v !== null || ((HUNDRED.has(raw[i]) && raw[i] !== 'so') || THOUSAND.has(raw[i]));
    if (!starts) { out.push(raw[i]); i++; continue; }
    const run = [];
    while (i < raw.length && (valueOf(raw[i]) !== null || HUNDRED.has(raw[i]) || THOUSAND.has(raw[i]) || (run.length && raw[i] === 'and' && valueOf(raw[i + 1] || '') !== null))) { if (raw[i] !== 'and') run.push(raw[i]); i++; }
    // digit by digit: "seven zero seven"
    if (run.length >= 3 && run.every(w => !/^\d+$/.test(w) && valueOf(w) !== null && valueOf(w) < 10)) { out.push(run.map(valueOf).join('')); continue; }
    let total = 0, part = 0, last = null;
    const flush = () => { if (last !== null) out.push(String(total + part)); total = 0; part = 0; last = null; };
    for (const w of run) {
      if (HUNDRED.has(w)) { part = (part || 1) * 100; last = 'h'; }
      else if (THOUSAND.has(w)) { total += (part || 1) * 1000; part = 0; last = 't'; }
      else {
        v = valueOf(w);
        if (last === 'n' && !(part % 100 >= 20 && part % 10 === 0 && v < 10)) flush();   // two separate numbers, except "twenty five"
        part += v; last = 'n';
      }
    }
    flush();
  }
  return out;
}

module.exports = { tokens, WORDS };
