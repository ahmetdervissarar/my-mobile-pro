// RafSkoru — İki okuma arasındaki metin farkı "anlamı aynı" mı? (proje sahibi kararı, 2026-12-21)
//
// "Tek kelimelik farklardan çok etkilenme; anlamı aynıysa depoya al." Bu modül yalnız
// emin-olunamayan.mts'nin "bekletilsin mi" kararında kullanılır. Aday yine iki okumayla depoya
// girer (durum: disagreed) ve doğru yazımı onay ekranında insan seçer; burada değer seçilmez.
//
// Anlamı aynı sayılanlar (deterministik):
//   - Büyük/küçük harf, noktalama, virgül, kesme işareti, boşluk farkı.
//   - İçindekilerde en fazla 3 kelimede küçük yazım farkı (en fazla 2 harf), şu şartlarla:
//     kelimede rakam yok; iki kelime aynı alerjen köklerini taşıyor (fındık/fıstık gibi farklı
//     alerjenler asla eşlenmez); "içerir/içermez/değil" gibi anlam çeviren kelimeler birebir aynı.
//   - İçindekilerde bir okumanın listeden sonra fazladan cümle(ler) alması (ör. "Kuru maddede en az
//     %45 süt yağı içerir."), yeter ki fazladan kısım yeni bir alerjen kökü ya da eser/iz/bulaşma
//     ifadesi getirmesin.
// Alerjen ve eser cümlelerinde yalnız harf/noktalama farkı ve cümlenin başındaki "Alerjen Uyarısı:" /
// "Alerjen Bilgisi:" başlığı farkı kabul edilir (proje sahibi kararı, 2026-12-22: iki başlık aynı şeyi
// söyler; ambalajda "Allerjen" diye basılmış ya da yalnız "Alerjen:" yazan başlık da aynıdır). Başlıktan sonraki cümle birebir aynı
// olmalıdır. Bir okumada boş, diğerinde dolu alan "anlamı aynı" değildir; tek istisna (proje sahibi
// kararı, 2026-12-23): alerjen cümlesi alanındaki metin yalnız yazı biçimini anlatıyorsa ("Alerjenler
// koyu yazılmıştır.") hangi alerjenin bulunduğunu söylemez, diğer okumada olmaması fark sayılmaz.
// Metindeki her kelime FORMAT_ONLY_WORDS içinde olmalıdır; başka tek kelime (ör. alerjen adı) varsa
// fark yine bekletir. Besin değerleri bu modülün konusu değildir.

const ALLERGEN_STEMS = [
  'süt', 'laktoz', 'krema', 'kaymak', 'peynir', 'yoğurt', 'tereyağ', 'whey', 'kazein', 'kefir', 'ayran',
  'gluten', 'buğday', 'arpa', 'çavdar', 'yulaf', 'irmik', 'siyez', 'bulgur', 'kamut', 'spelt',
  'yumurta', 'soya', 'fıstık', 'fındık', 'badem', 'ceviz', 'kaju', 'antep', 'pekan', 'makadamya',
  'brezilya', 'susam', 'tahin', 'hardal', 'kereviz', 'balık', 'karides', 'yengeç', 'midye', 'kalamar',
  'ahtapot', 'istakoz', 'kabuklu', 'lupin', 'bakla', 'sülfit', 'kükürt', 'bisülfit',
];
const MEANING_GUARDS = ['içer', 'değil', 'yok', 'hariç', 'olmayan', 'ermez', 'armaz'];
const TRACE_WORDS = /içerebilir|eser|iz miktar|bulaş|bulunabilir|üretildiği|aynı tesis/;

export const normalize = (s: string | null | undefined): string =>
  (s ?? '')
    .replace(/[’‘`´]/g, "'")
    .replace(/(?<=\p{L})'(?=\p{L})/gu, '') // "Yağ'dan" = "Yağdan"
    .toLocaleLowerCase('tr')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim();

const tokens = (s: string) => normalize(s).split(' ').filter(Boolean);
const stems = (t: string) => ALLERGEN_STEMS.filter((k) => t.includes(k)).sort().join(',');
const guarded = (t: string) => /\d/.test(t) || MEANING_GUARDS.some((g) => t.includes(g));

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Kelime dizileri aynı mı (en fazla 3 güvenli yazım farkıyla)? Farklı kelime çiftlerini döndürür; uymuyorsa null. */
function fuzzyTokens(a: string[], b: string[]): string[] | null {
  if (a.length !== b.length) return null;
  const diffs: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (guarded(a[i]) || guarded(b[i])) return null;
    if (stems(a[i]) !== stems(b[i])) return null;
    if (lev(a[i], b[i]) > 2) return null;
    diffs.push(`${a[i]}/${b[i]}`);
  }
  return diffs.length <= 3 ? diffs : null;
}

// Ondalık noktayı ("%72.60") cümle sonu saymadan cümlelere böler.
const sentences = (s: string) => s.split(/(?<=\.)(?!\d)\s*/).filter((x) => x.trim());

// Yalnız cümlenin en başındaki, iki noktayla biten başlık; başka hiçbir kelime atılmaz.
const ALLERGEN_HEADING = /^\s*all?erjen(?:\s+(?:uyarısı|bilgisi))?\s*:\s*/u;
const withoutHeading = (s: string) => normalize(s.toLocaleLowerCase('tr').replace(ALLERGEN_HEADING, ''));

// Kapalı kelime listesi: yalnız alerjenlerin ambalajda NASIL yazıldığını anlatan cümleler.
const FORMAT_ONLY_WORDS = new Set((
  'alerjen alerjenler alerjendir allerjen allerjenler allerjendir ürünler maddeler bileşenler ' +
  'koyu kalın italik bold punto renk renkle yazı yazılar ile ve olarak ifade edilen ' +
  'yazılmıştır gösterilmiştir belirtilmiştir işaretlenmiştir'
).split(' '));
const FORMAT_WORD = /^(?:koyu|kalın|italik|bold)$/;
function formatOnly(s: string): boolean {
  const t = withoutHeading(s).split(' ').filter(Boolean);
  return t.every((w) => FORMAT_ONLY_WORDS.has(w)) && t.some((w) => FORMAT_WORD.test(w)) && t.some((w) => /^all?erjen/.test(w));
}

export type Verdict = { same: boolean; kind?: 'harf-noktalama' | 'baslik' | 'bicim-cumlesi' | 'yazim' | 'ek-cumle'; detail?: string };

export function sameMeaning(field: string, x: string | null | undefined, y: string | null | undefined): Verdict {
  if (!x || !y) {
    const only = x || y;
    return field === 'allergenStatementText' && only && formatOnly(only)
      ? { same: true, kind: 'bicim-cumlesi', detail: `yalnız bir okumada: "${only.trim()}"` }
      : { same: false };
  }
  if (normalize(x) === normalize(y)) return { same: true, kind: 'harf-noktalama' };
  if (field !== 'ingredientsText') {
    const rest = withoutHeading(x);
    return rest && rest === withoutHeading(y) ? { same: true, kind: 'baslik' } : { same: false };
  }

  const fz = fuzzyTokens(tokens(x), tokens(y));
  if (fz) return { same: true, kind: 'yazim', detail: fz.join(', ') };

  // Bir okuma listeden sonra fazladan cümle almış mı?
  const [shortT, longT] = tokens(x).length <= tokens(y).length ? [x, y] : [y, x];
  const sent = sentences(longT);
  for (let k = 1; k < sent.length; k++) {
    const head = sent.slice(0, k).join(' ');
    const tail = sent.slice(k).join(' ');
    const ok = fuzzyTokens(tokens(head), tokens(shortT));
    if (!ok) continue;
    const headStems = new Set(tokens(head).flatMap((t) => ALLERGEN_STEMS.filter((s) => t.includes(s))));
    const tailStems = tokens(tail).flatMap((t) => ALLERGEN_STEMS.filter((s) => t.includes(s)));
    if (tailStems.every((s) => headStems.has(s)) && !TRACE_WORDS.test(normalize(tail))) {
      return { same: true, kind: 'ek-cumle', detail: `bir okumada fazladan: "${tail.trim().slice(0, 60)}${tail.trim().length > 60 ? '…' : ''}"` };
    }
  }
  return { same: false };
}
