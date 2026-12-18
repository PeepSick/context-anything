# Context Anything

**Switch Anything. Continue Everything.**

Yapay zeka ajanları için evrensel, yerel öncelikli bağlam taşınabilirliği ve oturum sürekliliği.

[Web sitesi](https://contextanything.com) | [Kullanım Kılavuzu](./USAGE.md) | [Platform Matrisi](./PLATFORMS.md) | [Tehdit Modeli](./THREAT_MODEL.md) | [Kurtarma Rehberi](./RECOVERY.md) | [English](./README.md)

**Context Anything** (`context-anything`, kısa diğer ad `ctxa`, geriye uyumlu diğer ad `usb-ctx`), yapay zeka kodlama ajanları, CLI araçları, IDE'ler ve web sohbet oturumları için bağımsız, sıfır bağımlılıklı, yerel öncelikli bağlam taşınabilirliği ve oturum sürekliliği aracıdır. Eski adı USB Context Bridge olan ürün; bir ajan kotaya takıldığında, çöktüğünde, bağlam penceresi dolduğunda veya sağlayıcı değiştirdiğinizde yapılandırılmış görev durumunuzu, mimari kararlarınızı ve bütünlüğü doğrulanmış Git kontrol noktalarınızı makinenizde korur.

## Mimari İlkeler

- **Sıfır çalışma zamanı npm bağımlılığı**: saf Node.js ESM (Node.js `>=20.0.0` gerekir; LTS önerilir). Ürün paketinin çalışma zamanı veya geliştirme bağımlılığı yoktur; tanıtım sayfası derleme araçları yalnızca depo kökündedir.
- **Harici altyapı yok**: PostgreSQL, Redis, Docker, bulut hesabı, gömme modeli veya ücretli yapay zeka API'si gerekmez.
- **Bağımsız**: USB Plus olmadan kurulur ve çalışır. İsteğe bağlı entegrasyon sözleşmesi [`CONTRACT.md`](./CONTRACT.md) içinde açıklanmıştır.
- **Yerel öncelikli depolama**: proje başına izole JSON dosyaları `~/.usb-context-bridge/projects/<projectId>.json` konumunda `0600` izinleriyle tutulur; süreçler arası kilitleme, revizyon kontrolleri ve atomik `fsync` yazma kullanılır. Eski veri klasörü adı, mevcut kurulumlar veri kaybı olmadan çalışmaya devam etsin diye korunmuştur.

## Hızlı Başlangıç

```bash
# CLI'yi npm'den global olarak kurun
npm install -g @peepsick/context-anything
context-anything doctor

# Kurmadan tek seferlik çalıştırın
npx @peepsick/context-anything doctor

# Kullanmaya başlayın
ctxa init --name "Uygulamam" --repo .
ctxa checkpoint uygulamam --agent claude-code --next "Kimlik doğrulama ara yazılımını ekle"
ctxa resume uygulamam --format prompt --max-chars 12000
```

Veya kurulum yapmadan kaynaktan çalıştırın:

npm ile kurduysanız tek komut yeterli: panel tarayıcıda eşleşmiş olarak açılır (elle eşleştirmek isterseniz `context-anything token`):

```bash
context-anything dashboard
```

Kaynaktan çalıştırıyorsanız:

```bash
# 1. Kimlik doğrulamalı yerel dashboard ve HTTP JSON-RPC köprüsünü başlatın
node server.mjs
# İkinci terminalde tarayıcı eşleştirme kodunu alın:
node cli.mjs token

# 2. Veya CLI'yi doğrudan depo checkout'undan çalıştırın
cd usb-context-bridge
node cli.mjs doctor
node cli.mjs init --name "Uygulamam" --repo .
node cli.mjs checkpoint uygulamam --agent claude-code --next "Kimlik doğrulama ara yazılımını ekle"
node cli.mjs resume uygulamam --format prompt --max-chars 12000
```

Aşağıdaki örnekler `context-anything` kullanır; kısa diğer ad `ctxa`, eski komut `usb-ctx` de desteklenir. Depo checkout'unda komut adı yerine `node cli.mjs` çalıştırın. Tek dosyalı `node setup.mjs` kurulumu doğrulanmış bağımsız kopyayı `context-anything/` klasörüne çıkarır.

## Uyumluluk

- Mevcut `USB_CONTEXT_DIR`, `USB_CONTEXT_PORT` ve `USB_CONTEXT_ALLOWED_WORKSPACES` değişkenleri desteklenmeye devam eder. Eski değişken tanımlı değilse `CONTEXT_ANYTHING_DIR`, `CONTEXT_ANYTHING_PORT` ve `CONTEXT_ANYTHING_ALLOWED_WORKSPACES` diğer adları kullanılır.
- Mevcut veri dosyaları, paket şemaları, kontrol noktası zincirleri, şifreli yedekler, MCP araç adları (`usb_context_*`), yönetilen kural işaretleri ve platform yapılandırma anahtarları/yolları eski kimliklerini korur.

## Temel Yetenekler (v0.3.1)

- **SHA-256 Doğrulamalı Evrensel Paketler**: Dışa aktarımlar kanonik SHA-256 özeti (`sha256-canonical-v1`) üretir; içe aktarımlar şema sürümü, türler, iç içe geçme derinliği, son kullanma, prototip kirliliği anahtarları ve özet bütünlüğünü kalıcı veriye dokunmadan doğrular. *(Not: SHA-256 beklenen özete karşı bozulma/oynama tespit eder; kriptografik imzalayan kimliği kanıtlamaz.)*
- **Süreçler Arası Kilitleme ve İyimser Revizyonlar**: Eşzamanlı MCP sunucuları, CLI komutları ve dashboard düzenlemeleri atomik `O_CREAT | O_EXCL` proje kilitleriyle koordine olur; bayat PID kurtarma ve revizyon kontrolleri içerir.
- **İçe Aktarma Çakışma Güvenliği ve Yedekler**: İçe aktarımlar varsayılan olarak yinelenen proje kimliklerini reddeder; `--dry-run`, `--strategy new-project|merge|replace --confirm` ile `context-anything backup` (isteğe bağlı AES-256-GCM + scrypt şifreleme) ve `context-anything restore` desteklenir.
- **Birleşik Kapalı Kalan Gizli Bilgi Koruması**: Girdiler, kalıcı kayıtlar, Git metadatası, CLI çıktıları, MCP yanıtları, Markdown/prompt dışa aktarımları ve tarayıcı çıktıları taranır; eşleşen gizli değerler hata mesajlarında gösterilmez.
- **Sıkılaştırılmış Yerel HTTP ve Tarayıcı Modu**: Yalnızca loopback bağlama, `Host` ve `Origin` doğrulama, eşleştirme kodu + `HttpOnly; SameSite=Strict` + CSRF kimlik doğrulaması, katı CSP nonce'ları ve yalnızca tarayıcı modu için açık doğrulanmamış etiketi.
- **Doğru Git Ön Kontrolü**: Dallanma değişiklikleri, commit değişiklikleri, ayrık HEAD, eksik depolar ve aynı commit'teki sahnelenmiş/sahnelenmemiş/izlenmeyen çalışma ağacı değişikliklerini sınırlı parmak iziyle algılar.
- **Otomatik Kontrol Noktaları, İzleme Modu ve Kurtarma**: Görev/karar güncellemelerinde ve düzgün kapanışta kontrol noktaları, isteğe bağlı `context-anything watch <projectId>` ve Git'i sıfırlamadan `context-anything recover <projectId>`.
- **Deterministik Bağlam Sıkıştırma**: Hedeflere, güvenlik kısıtlarına, aktif görevlere, kritik/sabitlenmiş kararlara, engellere ve doğrulanmış çalışma durumuna `--max-chars` karakter sınırı içinde sabit bir öncelik sırası uygular.
- **Proje Kapsamlı MCP İzolasyonu**: MCP stdio `--project <id>` izolasyonunu tercih eder (`node server.mjs --mcp --project <id> [--read-only]`); `--allow-global` açıkça seçilmedikçe örtük genel erişimi reddeder.
- **Tavsiye Niteliğinde Kurallar (Otomatik Kanca Yok)**: Yönetilen talimat blokları (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md`) yalnızca tavsiyedir; yerel otomatik oturum yakalama ve istemci yaşam döngüsü kancaları uygulanmamış ve doğrulanmamıştır.

### Ücretsiz kapsam

Context Anything Free, AI kodlama ajanları için **yapılandırılmış proje hafızasıdır**: açıkça kaydettiğiniz görevler, kararlar, kurallar, kontrol noktaları ve Git durumu. Ham konuşma ve dosya içe alma ertelendi; bu sürüme dahil değildir.

### Karakter bütçesi, token garantisi değil

Bağlam bütçeleri ve depolama sınırları karakter veya byte üzerinden uygulanır; `--max-chars`, üretilen çıktının karakter sayısına göre uygulanır. `approxTokens` yalnızca gösterim için kullanılan bir tahmindir ve bütçeyi uygulamak için hiç kullanılmaz. Hedef modelin gerçek bağlam sınırı kullanıcının sorumluluğundadır: bu tahmin, bağlamın herhangi bir modelin token penceresine veya sınırına sığacağını garanti etmez ve onu gerçek bir sınıra çeviren hiçbir çarpan kullanılmaz. Ölçtüğümüz örneklerde sağlayıcı-raporlu gerçek token sayıları tahminin 1,4–2,1 katıydı (genel ortalama mutlak hata %41, en kötü durum %52); bu aralık garantili bir üst sınır değildir, başka modellerde veya içerik türlerinde daha yüksek olabilir. Hedef model ve içerik türü için pay bırakın.

## Real-Time Context Transfer Metrics

Her CLI aktarımı, MCP yanıtı, HTTP dışa aktarma/checkpoint yanıtı ve panel aktarımı şu metrikleri gösterir: Original Context Tokens, Optimized Context Tokens, Estimated Size Reduction (token cinsinden; saklanan proje kaydına göre metin boyutu farkıdır, ölçülmüş token tasarrufu **değildir**; gerçek model kullanımı gözlenmediği için `measuredTokensSaved` değeri `null`dır), Reduction Percentage, Original Context Size (KB), Optimized Context Size (KB), Processing Time (ms), Tokenizer / Target Model ve Measurement Type.

Sayımlar şimdilik **Estimated** olarak işaretlenir: orijinal ve optimize bağlam aynı yerel `approxTokens` tahmin edicisiyle ölçülür (`ceil(karakter sayısı / 4)`, CRLF/CR satır sonları normalize edilerek); çünkü sıfır bağımlılıklı pakette model tokenizer'ı yoktur. Estimated değerler karaktere dayalı tahminlerdir ve gerçek bir model tokenizer'ından farklı olabilir. Claude Code üzerinden sağlayıcı-raporlu token sayılarıyla yapılan benchmark'ımızda (Claude Haiku 5.5 ile 12 örnek; Claude Sonnet 5.5 ile 4 örnekli çapraz kontrol de aynı yönü gösterdi), `approxTokens` gerçek token sayısını sistematik olarak düşük gösterdi: ortalama olarak pretty JSON'da %36, İngilizce düz metinde %35, JavaScript kodunda %43 ve Türkçede %51 (genel ortalama mutlak hata %41, en kötü durum %52; gerçek token sayısı ölçtüğümüz örneklerde tahminin 1,4–2,1 katıydı). Azalma pozitif yüzde olarak gösterilir (CLI satırında `(88.8% reduction)`, panelde `88.8%`); bağlam büyüdüğünde artış gizlenmeden ayrıca `36.4% increase` olarak gösterilir. JSON çıktısında `reductionPercentage` azalmada pozitif, büyümede negatif kalır. Ölçüm yerel ve çevrimdışıdır; harici ağ çağrısı veya ücretli API kullanılmaz; metrikler API maliyet tasarrufu olarak sunulmaz. Azalma yüzdeleri bu tahmini sayımları yansıtır; sağlayıcı tarafından ölçülen token kullanımı veya maliyet tasarrufu değildir. Atlanan ayrıntılar için tam proje kaydına `usb_context_get` MCP aracıyla (veya CLI'da `context-anything export <id> --format json --full` ile) erişilebilir.

## Lisans

MIT. Bkz. [LICENSE](./LICENSE).
