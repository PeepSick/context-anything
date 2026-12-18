<div align="center">

<img src="docs/logo.png" alt="Context Anything logosu" width="560" />

# Context Anything Free — Switch Anything. Continue Everything.

- Ajanlar arası bağlam taşıma.
- Yapılandırılmış proje hafızası ve checkpoint.
- Yerel, çevrimdışı, açık kaynak.
- CLI ve MCP entegrasyonu.
- Temel context sıkıştırma.

**AI oturumun bittiğinde projen sıfırdan başlamaz.**

AI kodlama ajanları için yerel öncelikli bağlam köprüsü. Önemli olanları — görevleri, kararları, kontrol noktalarını ve Git durumunu — kaydet, sonra işe başka bir ajan, IDE veya sohbetle devam et.

**Ücretsiz ve açık kaynak · Sıfır çalışma zamanı npm bağımlılığı · Bulut hesabı gerekmez**

[**Başlayın**](#hızlı-başlangıç) · [Nasıl çalışır](#nasıl-çalışır) · [Desteklenen iş akışları](#desteklenen-iş-akışları) · [Dokümantasyon](#dokümantasyon) · [Web sitesi](https://contextanything.com) · [English](./README.md)

</div>

---

## AI oturumun bitti. Projen bitmedi.

Claude Code kotasını tüketir. Codex'i açarsın. Ya da Gemini, Cursor veya yeni bir sohbete geçersin. Yeni asistan son kararı, başarısız testi veya değiştirmek üzere olduğun şeyi bilmez.

**Context Anything, çalışmanın taşınabilir ve yapılandırılmış bir kaydını senin makinende tutar.** Projeyi hafızadan yeniden kurmak yerine bir kontrol noktası oluştur ve doğrulanmış devam paketini sonraki oturumuna taşı.

- **İşi hatırla:** aktif görev, sonraki adımlar, engeller ve mimari kararlar.
- **Neyin değiştiğini bil:** Git dalı, commit ve daha güvenli devam kontrolleri için sınırlı çalışma ağacı değişiklikleri.
- **İş akışını değiştir:** MCP destekli bir ajan, CLI, IDE veya kopyala-yapıştır istemi kullan.
- **Daha az bağlam paylaş:** her şeyi tekrar tekrar yapıştırmak yerine odaklı, boyutu sınırlı bir devam istemi üret.
- **Kontrolde kal:** yerel dosyalar, kapsamlı erişim, sır kontrolleri ve içe aktarma çakışmalarının açık işlenmesi.

> **Bu ne değildir:** Gizli model hafızasını veya özel sohbet oturumlarını çıkarmaz, kotayı otomatik olarak aşmaz ya da başka bir modelin önceki modelin akıl yürütmesini yeniden üreteceğini garanti etmez. Süreklilik, kaydettiğin bağlama bağlıdır.

**Ücretsiz kapsam:** Context Anything Free, AI kodlama ajanları için yapılandırılmış proje hafızasıdır: açıkça kaydettiğin görevler, kararlar, kurallar, kontrol noktaları ve Git durumu. Ham konuşma ve dosya içe alma ertelendi; bu sürüme dahil değildir.

## 30 saniyede görün

```bash
# Standalone ürün klasöründen (usb-context-bridge/):
node cli.mjs init --id my-app --name "My App" --repo /path/to/my-app

# Ajan değiştirmeden önce ilerlemeyi kaydet:
node cli.mjs checkpoint my-app \
  --agent claude-code \
  --done "Login endpoint implemented" \
  --next "Add refresh-token tests"

# Yeni bir ajanı veya web sohbetini kompakt bir devir teslimiyle aç:
node cli.mjs resume my-app --format prompt --max-chars 12000
```

**Sonuç:** kaydedilen hedefi, çalışma durumunu, kararları ve sonraki adımları içeren bir devam istemi. Temel kayıtlar yerelde ve kurtarılabilir kalır. `--max-chars` bir karakter sınırıdır, **ölçülmüş token bütçesi değildir**.

## Hızlı başlangıç

**Node.js 20+** ve depo farkındalıklı kontrol noktaları için **Git** gerekir. Veritabanı, Docker veya harici API anahtarı gerekmez.

### Seçenek A — npm'den kur

```bash
npm install -g @peepsick/context-anything
context-anything doctor

# Kurmadan tek seferlik çalıştırın
npx @peepsick/context-anything doctor
```

### Seçenek B — Kaynaktan çalıştır

```bash
git clone https://github.com/PeepSick/context-anything.git
cd context-anything/usb-context-bridge
node cli.mjs doctor
node cli.mjs init --id my-app --name "My App" --repo /path/to/my-app
node cli.mjs status my-app
```

`/path/to/my-app` yerine projenin gerçek konumunu yazın.

### Seçenek C — Tek dosyalı kurulum

Depo kökünden çalıştırın:

```bash
node setup.mjs
cd context-anything
node cli.mjs doctor
```

Kurulum standalone bir `context-anything/` klasörü oluşturur. Mevcut eski kurulumlar için yükseltme yolunu seçmeden önce [yükseltme ve kurtarma notlarına](./usb-context-bridge/RECOVERY.md) bakın.

> **Paket durumu:** Paket adı `@peepsick/context-anything` (v0.3.0). İlk herkese açık sürüm henüz görünmüyorsa kaynaktan veya tek dosyalı kurulumdan kurun. CLI, yapılandırıldığı yerlerde geriye dönük uyumlu `usb-ctx` komutunun yanında `context-anything` / `ctxa` takma adlarını sağlar.

## Nasıl çalışır

```text
Ajan A / IDE / CLI
       |
       v
Görev + kararlar + Git kontrol noktası kaydet
       |
       v
Yerel Context Anything proje deposu
       |
       +---- Tam JSON / Markdown dışa aktarım
       +---- Odaklı devam istemi
       +---- Proje kapsamlı MCP araçları
       |
       v
Devam ön kontrolü: bütünlük + çalışma alanı + Git durumu
       |
       v
Ajan B / yeni oturum / başka bir makine
```

Dışa aktarılan bağlam paketinde kanonik SHA-256 bütünlük doğrulaması vardır. **Sağlama toplamı paketteki değişiklikleri tespit eder; içeriği kimin yazdığını kanıtlayan bir imza değildir.** Alan ajan, işlem yapmadan önce çalışma alanını ve izinlerini bağımsız olarak doğrulamalıdır.

## Desteklenen iş akışları

| İş akışı | Nasıl | Ne beklenir |
| --- | --- | --- |
| Yeni oturum, aynı ajan | `resume --format prompt` | Kayıtlı bağlama dayalı taşınabilir istem |
| AI kodlama ajanlarını değiştir | Proje kapsamlı stdio MCP veya istem dışa aktarım | Hedef adaptörü destekliyorsa bağlam erişimi |
| Web sohbetine geç | Kompakt istem | Elle kopyala/yapıştır; özel oturum içe aktarımı yok |
| Çökme sonrası devam | `recover` + `reconcile` | En son geçerli kayıtlı kontrol noktası; kaydedilmemiş iş değil |
| Bilgisayar değiştir | Yedek, geri yükleme ve açık depo taşıma | Veri taşınır; kod çıkışı ve yerel güven ayrı doğrulama gerektirir |
| Depo değişikliklerini karşılaştır | `reconcile` | Kayıtlı ve güncel Git durumunu raporlar |

**Uyumluluk kanıta dayalıdır.** MCP protokol testleri gerçek bir Claude Code, Codex, Gemini CLI, Antigravity veya Cursor uçtan uca devrini kanıtlamaz. Test edilmiş, elle ve test edilmemiş düzeyler için [platform uyumluluk matrisine](./usb-context-bridge/PLATFORMS.md) bakın. Yönetilen talimat dosyaları tavsiyedir; yerel otomatik oturum kancaları iddia edilmez.

## Kullanışlı komutlar

Aşağıdaki komutların tümü `usb-context-bridge/` içinden `node cli.mjs` (veya kurulu CLI takma adı) ile çalıştırılır.

```bash
node cli.mjs doctor
node cli.mjs status my-app
node cli.mjs task my-app --objective "Finish authentication" --next "Add tests"
node cli.mjs decision my-app --summary "Use rotating refresh tokens" --selected "Rotating refresh tokens" --rationale "Limits replay window and supports revocation" --critical --pin
node cli.mjs checkpoint my-app --agent codex --next "Run integration tests"
node cli.mjs reconcile my-app
node cli.mjs recover my-app
node cli.mjs resume my-app --format markdown --out handoff.md
node cli.mjs setup claude-code --dry-run
node cli.mjs platforms
```

Güvenli platform kurulumu, içe aktarma stratejileri, yedekleme, geri yükleme, izleyici ve proje kapsamlı MCP komutları için [tam kullanım kılavuzuna](./usb-context-bridge/USAGE.md) bakın.

### Yerel panel

npm ile kurduysanız tek komut yeterli: panel tarayıcıda eşleşmiş olarak açılır (elle eşleştirmek isterseniz `context-anything token`):

```bash
context-anything dashboard
```

Kaynaktan çalıştırıyorsanız:

```bash
# Terminal 1, usb-context-bridge/ içinde:
node server.mjs

# Terminal 2: yerel tarayıcı eşleştirme kodunu al
node cli.mjs token
```

HTTP arayüzü döngü geri dönüşü erişimi ve eşleştirme/kimlik doğrulama korumaları için tasarlanmıştır. Portunu herkese açık internete açmayın.

## Bağlam sıkıştırma

Context Anything temel bağlam sıkıştırmayı içerir: aktif görevlere, temel kararlara, engellere, güvenlik kısıtlarına ve doğrulanmış çalışma durumuna sabit bir öncelik sırası uygulayan deterministik, boyutu sınırlı devam istemleri. `--max-chars` ölçülmüş token bütçesi değil, karakter sınırıdır.

**Karakter bütçesi, model token garantisi değildir:** Bağlam bütçeleri ve depolama sınırları karakter veya byte üzerinden uygulanır; `--max-chars`, üretilen çıktının karakter sayısına göre uygulanır. `approxTokens` yalnızca gösterim için kullanılan bir tahmindir ve bütçeyi uygulamak için hiç kullanılmaz. Hedef modelin gerçek bağlam sınırı kullanıcının sorumluluğundadır: bu tahmin, bağlamın herhangi bir modelin token penceresine veya sınırına sığacağını garanti etmez ve onu gerçek bir sınıra çeviren hiçbir çarpan kullanılmaz. Ölçtüğümüz örneklerde sağlayıcı-raporlu gerçek token sayıları tahminin 1,4–2,1 katıydı (genel ortalama mutlak hata %41, en kötü durum %52); bu aralık garantili bir üst sınır değildir, başka modellerde veya içerik türlerinde daha yüksek olabilir. Hedef model ve içerik türü için pay bırakın.

### Real-Time Context Transfer Metrics

Her CLI aktarımı, MCP yanıtı ve panel aktarımı aynı yerel metrikleri gösterir: Original Context Tokens, Optimized Context Tokens, Estimated Tokens Saved (Measurement Type Exact olduğunda Tokens Saved olarak gösterilir), Reduction Percentage, Original Context Size (KB), Optimized Context Size (KB), Processing Time (ms), Tokenizer / Target Model ve Measurement Type.

Sayımlar şimdilik **Estimated** olarak işaretlenir: orijinal ve optimize bağlam aynı yerleşik `approxTokens` tahmin edicisiyle ölçülür (`ceil(karakter sayısı / 4)`, CRLF/CR satır sonları normalize edilerek); çünkü pakette model tokenizer'ı yoktur. Estimated değerler karaktere dayalı tahminlerdir ve gerçek bir model tokenizer'ından farklı olabilir. Claude Code üzerinden sağlayıcı-raporlu token sayılarıyla yapılan benchmark'ımızda (Claude Haiku 5.5 ile 12 örnek; Claude Sonnet 5.5 ile 4 örnekli çapraz kontrol de aynı yönü gösterdi), `approxTokens` gerçek token sayısını sistematik olarak düşük gösterdi: ortalama olarak pretty JSON'da %36, İngilizce düz metinde %35, JavaScript kodunda %43 ve Türkçede %51 (genel ortalama mutlak hata %41, en kötü durum %52; gerçek token sayısı ölçtüğümüz örneklerde tahminin 1,4–2,1 katıydı). Azalma pozitif yüzde olarak gösterilir (CLI satırında `(88.8% reduction)`, panelde `88.8%`); bağlam büyüdüğünde artış gizlenmeden ayrıca `36.4% increase` olarak gösterilir. JSON çıktısında `reductionPercentage` azalmada pozitif, büyümede negatif kalır. Metrikler harici ağ çağrısı veya ücretli API olmadan yerelde ölçülür ve API maliyet tasarrufu olarak sunulmaz. Azalma yüzdeleri bu tahmini sayımları yansıtır; sağlayıcı tarafından ölçülen token kullanımı veya maliyet tasarrufu değildir. Atlanan ayrıntılar için tam proje kaydına `usb_context_get` MCP aracıyla (veya CLI'da `context-anything export <id> --format json --full` ile) erişilebilir.

## Varsayılan olarak yerel öncelikli

- **Zorunlu bulut hizmeti yok:** standalone bağlam motoru çevrimdışı çalışır.
- **Çalışma zamanı npm bağımlılığı yok:** Node.js çekirdeği yerleşik modülleri kullanır; ayrı pazarlama sitesinin kendi derleme bağımlılıkları vardır.
- **Kurtarılabilir proje verisi:** kontrol noktaları ve kararlar yerelde tutulur; açık yedekleme/geri yükleme iş akışları vardır.
- **Daha güvenli devirler:** bütünlük kontrolleri, sır filtreleme, çalışma alanı doğrulaması ve içe aktarma çakışması işleme.
- **Kapsamlı MCP erişimi:** ajan yapılandırması başına bir proje tercih edin; genel erişim açıkça etkinleştirilmelidir.

Güvenlik önlemleri riski azaltır ancak her sırrı tespit etmeyi veya güvenilmeyen bir işletim sistemine karşı savunmayı garanti edemez. [Güvenlik modelini](./usb-context-bridge/SECURITY.md) ve [tehdit modelini](./usb-context-bridge/THREAT_MODEL.md) okuyun.

## Context Anything + USB Plus

Context Anything **standalone**dır. USB Plus, ajan koordinasyonu ve güvenilir dağıtım için isteğe bağlı bir entegrasyon yoludur — aracı kullanmanın **ön koşulu değildir**.

[Entegrasyon sözleşmesi](./usb-context-bridge/CONTRACT.md) amaçlanan sınırı tanımlar: Context Anything kayıtlı bağlamı yönetir; [USB Plus](https://github.com/PeepSick/usbplus) ajan koordinasyonunu, kimliği ve görev sahipliğini yönetir. Sözleşme tek başına tam uçtan uca entegrasyonun yayınlandığını kanıtlamaz.

## Depo yapısı

| Yol | Amaç |
| --- | --- |
| [`usb-context-bridge/`](./usb-context-bridge/) | Standalone CLI, stdio MCP sunucusu, yerel HTTP API, panel, testler ve dokümanlar |
| [`setup.mjs`](./setup.mjs) | Tek dosyalı standalone kurulum |
| [`src/`](./src/) | [contextanything.com](https://contextanything.com) için Vite/React tanıtım sitesi |
| [`docs/`](./docs/) | Destek dokümanları ve medya (varsa) |

Eski `usb-context-bridge/` klasör adı uyumluluk için korunur; **ürün adı Context Anything**dir. Standalone ürünün çalışma zamanı bağımlılıkları ile web sitesinin derleme bağımlılıkları ayrıdır.

### Web sitesini geliştirme

```bash
# Landing-site derleme bağımlılıklarını commit'lenmiş lockfile'dan kurar.
# Context Anything'in kendisi npm'de yayınlanmadı.
npm ci
npm run dev
npm run build
npm run preview
npm run lint
```

### Standalone ürünü test etme

```bash
cd usb-context-bridge
npm test
```

## Dokümantasyon

[Tam kullanım kılavuzu](./usb-context-bridge/USAGE.md) · [Platform durumu](./usb-context-bridge/PLATFORMS.md) · [Kurtarma](./usb-context-bridge/RECOVERY.md) · [Güvenlik](./usb-context-bridge/SECURITY.md) · [Tehdit modeli](./usb-context-bridge/THREAT_MODEL.md) · [USB Plus sözleşmesi](./usb-context-bridge/CONTRACT.md)

## Katkı

Hata mı buldunuz, test edilecek bir ajan adaptörünüz mü var veya dokümanları mı geliştirmek istiyorsunuz? Katkılar memnuniyetle karşılanır.

[Issue açın](https://github.com/PeepSick/context-anything/issues/new/choose) · [Katkı rehberi](./CONTRIBUTING.md) · [Davranış Kuralları](./CODE_OF_CONDUCT.md) · [Tartışmalar](https://github.com/PeepSick/context-anything/discussions)

Güvenlik açıklarını herkese açık issue yerine [GitHub özel güvenlik açığı bildirimi](https://github.com/PeepSick/context-anything/security/advisories/new) üzerinden bildirin.

Genel sorular için: [info@contextanything.com](mailto:info@contextanything.com).

## Lisans

MIT — bkz. [LICENSE](./LICENSE).

## Marka

MIT lisansı yalnızca kodu kapsar. **Context Anything** adı, logosu ve [contextanything.com](https://contextanything.com) **PeepSick (PEEPSICK LIMITED)** marka varlıklarıdır; fork'lar bu adı veya logoyu kendi ürünleri için kullanamaz. Ayrıntılar ve MIT kapsamı dışındaki logo dosyaları için [TRADEMARK.md](./TRADEMARK.md) dosyasına bakın. Marka izni talepleri: [info@contextanything.com](mailto:info@contextanything.com).

<div align="center">

**Bağlamın senin. Makinen senin. Sıradaki ajanın.**

[PeepSick Labs](https://peepsicklabs.com) tarafından geliştirildi.

</div>
