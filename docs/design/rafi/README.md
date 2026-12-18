# RafSkoru · Rafi ile ilk karşılaşma

**Küçük yazılar. Büyük kararlar.**
Etikette senin için önemli olanı gör.

Bir elinde ürün, öteki elinde alışveriş listesi. Aceleyle seçen birinin de her satırı okuyan birinin de aynı sorusu var. “Bu pakette benim için önemli ne var?” Rafi, etiketteki ayrıntılara dikkat çeken bir vaşak. Kararı tüketici verir.

## Güncel açılış · Hareketli mercek

[Etkileşimli önizleme](../rafi-mercek.html) ve [sesli video](rafi-mercek-v3.mp4) yeni geçişi gösterir. Önizlemede “Rafi’yle tanış” düğmesine, ardından formun iki yanına ve Rafi’ye dokunun. Video bir cihaz kaydı değildir.

Tek etikette iki eşit bölüm bulunur. Mercek ilk olarak “Eser miktarda yumurta içerebilir” uyarısını büyütür. 1,32–1,87 saniye arasında aşağı kayar ve 100 g için 376 kcal / 1590 kJ değerini büyütür. Uygulamada merceğin içinde aynı etiketin 1,58 kat büyütülmüş kopyası ters yönde hareket eder.

İlk açılışta “İçindekiler” ve “Enerji ve besin öğeleri” birlikte gösterilir. İkinci başlık [Tarım ve Orman Bakanlığı etiketleme kılavuzundaki tabloya](https://kirklareli.tarimorman.gov.tr/Belgeler/TGK_Gida_Etiketleme_Tuketici_Bilgilendirme_Yonetmelik_Kilavuzu.pdf#page=35) dayanır. Portakallı tahıl gevreğinin 100 g için gösterilen değerleri kurgusal bir özettir. İlk tanıtım 5,5 saniye, kayıtlı kullanıcı açılışı yaklaşık 1,4 saniye sürer.

Mobil uygulamada `apps/mobile/src/features/rafi/motion.ts` düğme ve iniş konumlarını hesaplar. Rafi patisiyle düğmeye basar, düğmenin üzerinde sola iki adım atar, arka bacaklarından güç alarak sıçrar ve ön patileriyle formun başına iner. Geçiş 3,11 saniye sürer. Cihazda hareket azaltma açıksa form doğrudan gösterilir.

Rafi formda çenesini patilerine yaslar. Dokunuşun bulunduğu bölgeye göre altı bakıştan birini seçer. Rafi’ye dokunulduğunda gülümser. Koordinatlar kaydedilmez. Uygulama kullanıcı seçimlerini cihazda saklar. Kayıtlı profil olduğunda sonraki açılışta kısa logo gösterimi yeterlidir. Tarayıcı önizlemesi seçimleri yalnızca geçerli sayfada tutar.

## Önceki beyaz zeminli sürüm · Profil akışı

[Etkileşimli demo](../rafskoru-rafi-beyaz.html) tek başına çalışır. [Sesli video](rafi-profil.mp4) ilk dokunuşu ve forma geçişi de gösterir. [Düzenlenebilir kaynak](beyaz.html) için aynı dizinde [Rafi](rafi.png) ve [beyaz zemin logosu](rafskoru-beyaz.svg) bulunmalı.

Rafi’nin gözlüğü ve elindeki kutu etiket okuma alışkanlığını temsil ediyor. Sağlık ve kaliteyle ilgili güveni, etiketteki ifadeyi doğru aktarması ve eksik bilgiyi belirtmesiyle kazanıyor. Buğday, yumurta ve süt, takip edilebilecek içeriklerin örnekleri. Kullanıcının seçimi veya bir ürüne ait risk değerlendirmesi anlamına gelmiyor.

- **İlk açılış** · Beyaz fonda 4,6 saniyelik animasyon. “Sesi aç” düğmesi, animasyon bittiyse sesli olarak yeniden oynatır. İşletim sisteminde hareket azaltma açıksa doğrudan son kare gösterilir. [Açılış melodisi](rafi-melodi.wav) ve [sıçrama efekti](rafi-sicrama.wav) 48 kHz mono ses dosyalarıdır.
- **Rafi’yle tanış** · Rafi 760 ms içinde küçülerek formun başına sıçrar. Üç adımın tamamı isteğe bağlıdır. Profil olmadan genel etiket okunabilir. Kişiselleştirme kullanıcının seçtiği alanlara dayanır.
- **Profil** · Sırasıyla 10 alerjen ve hassasiyet, 6 sağlık başlığı, 7 beslenme tercihi. Seçenekler `apps/mobile/src/userProfile/userProfileTypes.ts` dosyasındaki anahtarları kullanır. “Kaydet ve örneği gör” demo sayfasındaki geçici belleğe yazar. Sayfayı yenilemek veriyi siler. Örnek ürün sabit ve temsilîdir.
- **Mobil entegrasyon** · Uygulamaya aktarırken mevcut `loadUserSensitivityProfile` ile tercihleri okuyun. Kaydetme onayında `saveUserSensitivityProfile` ile `allergens`, `chronicSensitivities`, `healthPreferences` dizilerini cihazda saklayın. Önceki seçimleri koruyun. Mevcut beta ve gizlilik bildirimini kişisel seçimlerden önce tamamlayın. Ses tercihi ve tanıtımın görülme durumu sağlık profilinden bağımsız olmalı. Ürün sonuçları için mevcut risk motorunu kullanın.

## İlk sürüm · Mor zeminli demo

- [Tek dosyalık demo](../rafskoru-rafi.html) çevrimdışı çalışır. Telefona tek başına gönderilebilir.
- [Animasyon](rafskoru-acilis.mp4) sessiz, 1080 × 1920, 30 kare/sn, 6,2 saniye. Sunumda son kareyi okumak için ek süre var.
- [Düzenlenebilir prototip](index.html) yanındaki [karakter](rafi.png), [ikon taslağı](ikon.png) ve [vektör logo](rafskoru.svg) ile açılır. Paylaşım dosyası ve video bu sürümün çıktılarıdır.

## Hareket ve kimlik

1. **0–2,3 sn** · Mercek örnek ambalajdaki küçük yazıya yaklaşır. “Eser miktarda yumurta içerebilir” bütün halinde kalır.
2. **2,3–3,5 sn** · Merceğin turkuaz çerçevesiyle aynı renkte bir daire açılır. Rafi yükselir. Buğday, yumurta ve şeker simgeleri çevresine yerleşir. Bunlar görsel örneklerdir, kişisel uyarı göstermez.
3. **3,5–4,6 sn** · RafSkoru yazısı ve altındaki gülümseme belirir. “Rafi’yle tanış” örnek etiketi açar. Kullanıcı bilgi paylaşmadan üç farklı okuma biçimini dener.

Mor zemin (#4616A5), turkuaz gözlük (#14C9B3), sarı vurgu (#FFDF57) ve krem yazı (#FFFCF0) açılışta kullanılır. Küçük ikonda Rafi’nin yüzü, geniş alanda RafSkoru adı yer alır. Harfli bir kısaltma gerekirse RS birlikte kullanılır. Rafi geçici marka adıdır. Yayın öncesinde isim ve görsel benzerliği ayrıca araştırılmalı.

## Mobil uygulamaya aktarım önerisi

- Mevcut Expo SDK 54 uygulamasında sistem açılışını kısa, sabit ve mor tutun. İlk yerel ekran hazır olunca animasyonu React Native içinde başlatın. Rafi, mercek, vurgular ve logoyu ayrı katmanlar halinde hareket ettirin. Sunum videosunu uygulama yüklenirken indirmeyin.
- `apps/mobile/app/_layout.tsx` içinde mevcut beta ve gizlilik bildirimini koruyun. Bildirim, animasyonun üzerinde açılmasın. Animasyon bitince veya “Atla” seçilince gerekli bildirimi gösterin. Tanıtım tercihini bildirim kaydından ayrı tutun. Hareket azaltma açıksa son kareyi gösterin. Sonraki girişlerde tekrar bekletmeyin.
- `apps/mobile/app/(tabs)/index.tsx` için giriş sorusu **“Bugün hangi ürüne bakıyoruz?”** olabilir. “Ürün adıyla ara” ve “Barkod okut” aynı işin iki yolu. “Alerji profilim” ve “Beslenme tercihlerim” görünür kalsın. Tanıtımı profilden tekrar oynatmayı düşünün.
- `apps/mobile/app.json` için ikon taslağından opak iOS çıktısı, Android ön planı, düz zemin ve tek renk sürümü ayrıca hazırlayın. Yuvarlak maskede kulakları, küçük boyutta gözlükleri kontrol edin. Logo koyu zeminde kullanılmak üzere çizildi.

## Karar desteğinin sınırları

| Raftaki soru | Önce gösterilecek bilgi |
| --- | --- |
| “Yumurta uyarısı var mı?” | İçerik beyanını ve “içerebilir” uyarısını ayrı gösterin. Üretim hattı bilinmiyorsa bunu açıkça yazın. |
| “Gluten konusunda ne yazıyor?” | Ambalajdaki ifadeyi olduğu gibi aktarın. Örnekte “buğday unu (gluten)” açıkça yazıyor. |
| “Şeker miktarı planıma uyuyor mu?” | 100 g ve seçilen porsiyon değerlerini yan yana gösterin. Eklenen şeker veri yoksa hesaplanmaz. Kronik rahatsızlık için kişisel bir sınır üretmeyin. |
| “Aile kahvaltısı için neye bakmalıyım?” | Önce ilgili alerjen uyarıları, ardından porsiyon başına şeker, lif ve tuz. Aile örneği birden fazla kayıtlı profil bulunduğunu varsaymaz. |

Ürün sonucu ekranında alerjen uyarısı puanın üstünde ve açık metinle kalmalı. Örneğin “ortak hat bilgisi yok” ifadesi bir güvenlik onayı değildir. Gerçek kullanımda güncel etiket, veri kaynağı, tarih ve eksik alanlar erişilebilir olmalı. Demodaki değerler kurgusaldır. Bu çalışma uygulamanın karar motoruna veya kullanıcı verilerine bağlanmaz.
