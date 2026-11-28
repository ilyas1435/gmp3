# gmp3

واجهة لتحويل روابط YouTube ومصادر yt-dlp إلى ملفات MP3، مع دعم قوائم التشغيل وسجل التحويلات. هذه النسخة مُعدّة للتشغيل في Google Cloud Shell.

## المتطلبات

- Google Cloud Shell أو Ubuntu/Debian
- Node.js 20.19+ أو 22.12+
- pnpm 10
- Python 3
- `ffmpeg` و`aria2`

## التشغيل في Google Cloud Shell

نفّذ الأوامر التالية في Google Cloud Shell:

```bash
git clone https://github.com/ilyas1435/gmp3.git
cd gmp3
./gmp3 install
source ~/.bashrc
gmp3 start
```

يثبّت `install` متطلبات النظام و`pnpm`، ويضيف الاختصار `gmp3` إلى `~/.local/bin` ويحدّث `PATH` في `~/.bashrc`. إذا لم يكن الأمر متاحاً فوراً، نفّذ `source ~/.bashrc` كما في المثال. ويمكنك بدء التشغيل مباشرة بعد التثبيت بالأمر `./gmp3 start`.

### إصلاح نسخة قديمة من Cloud Shell

الإصدار `1.0.14` يضمّ إصلاحات ملف القفل واعتماديات الخادم والواجهة، بما فيها مكونات `tabs` و`select` ودوال المجموعات المطلوبة. إذا كنت مضطراً لإصلاح نسخة أقدم يدوياً وظهرت رسالة `ERR_PNPM_OUTDATED_LOCKFILE`، نفّذ الأوامر التالية مرة واحدة من مجلد `gmp3`. لا تنفذها على `1.0.14`؛ أمر `>>` يضيف إلى الملف وقد يكرر المفاتيح:

```bash
cat << 'EOF' >> pnpm-workspace.yaml
  '@replit/vite-plugin-cartographer': ^0.6.1
  '@replit/vite-plugin-dev-banner': ^0.1.2
  '@replit/vite-plugin-runtime-error-modal': ^0.0.6
  framer-motion: ^12.0.0
EOF
sed -i 's/"catalog"/"catalog:"/g' artifacts/yt-mp3/package.json
pnpm install --no-frozen-lockfile && ./gmp3 install && source ~/.bashrc
```

عند الجاهزية يطبع السكربت رابط `localhost`، ورابط Cloud Shell المؤقت إذا كان `WEB_HOST` متاحاً. بدلاً من ذلك، افتح **Web Preview** واختر المنفذ **8080**. الواجهة تمرر طلبات `/api` إلى الخادم المحلي على المنفذ 8081، لذلك لا تحتاج إلى فتح منفذ ثانٍ في المتصفح.

إذا كان أحد المنفذين مستخدماً، حدّد منفذين آخرين قبل التشغيل، مثلاً: `GMP3_WEB_PORT=3000 GMP3_API_PORT=3001 ./gmp3 start`.

لإيقاف التطبيق، اضغط `Ctrl+C` في الطرفية التي تشغّله. الاختصارات بعد التثبيت:

```bash
gmp3 start           # تشغيل التطبيق وإظهار الرابط
gmp3 update          # تحديث التطبيق من GitHub
gmp3 update-yt-dlp   # تحديث yt-dlp
gmp3 logs            # تشغيله مع سجلات GET/POST
gmp3 version         # عرض رقم النسخة
```

التشغيل العادي يخفي سجلات طلبات GET/POST المتكررة، لكنه يبقي أخطاء الخادم ورسائل التحويل. استخدم `gmp3 logs` لإظهار الطلبات؛ أوقف التشغيل العادي أولاً بـ `Ctrl+C`.

## معرفة الإصدار وتحديثه

رقم الإصدار الحالي موجود في `VERSION` ويظهر أعلى الموقع. ويمكن عرضه بالأمر:

```bash
pnpm version:show
```

الإصدار الحالي هو `1.0.14`. لتحديث التطبيق:

```bash
gmp3 update
```

يمكن فحص إصدار التطبيق وyt-dlp من صفحة الإعدادات. زر تحديث التطبيق ينسخ الأمر `gmp3 update`؛ أوقف التطبيق أولاً بـ `Ctrl+C` ثم نفّذ الأمر في Cloud Shell. زر تحديث yt-dlp ينسخ الأمر `gmp3 update-yt-dlp`، ويمكن تشغيله أثناء عمل التطبيق؛ التنزيلات الجديدة تستخدم النسخة بعد اكتمال التحديث. لا تشغّل صفحة الويب أوامر نظام مباشرة.

يقارن أمر التحديث النسخة المحلية بفرع `main`، ثم يجلب التحديثات ويثبت الاعتماديات وينظف الملفات القابلة لإعادة الإنشاء. إذا كانت هناك تعديلات محلية على ملفات المشروع، يتوقف بدلاً من الكتابة فوقها.

التنظيف يحذف مخرجات البناء وملفات TypeScript المؤقتة وذاكرة Vite وملفات yt-dlp غير المكتملة، ثم يحذف حزم pnpm القديمة غير المستخدمة. لا يحذف سجل التحويلات أو ملفات MP3 أو ملفات cookies وبيانات الاعتماد المحلية. عدد فيديوهات القناة يقبل أي عدد صحيح موجب دون سقف ثابت، ويحتفظ بالقيمة أثناء الكتابة. أمر `pnpm store prune` ينظف ذاكرة pnpm المشتركة فقط؛ إذا احتاج مشروع آخر إلى حزمة محذوفة من الذاكرة المؤقتة فسيعيد تنزيلها، ولا يحذف ملفات المشروع نفسه. لتنفيذ التنظيف يدوياً:

```bash
pnpm clean:generated
```

إذا بقي استخدام القرص مرتفعاً، افحص أين تذهب المساحة قبل حذف أي ملفات يدوياً:

```bash
du -sh node_modules "$(pnpm store path)" artifacts/api-server/data artifacts/api-server/uploads 2>/dev/null
```

ملفات `data` و`uploads` هي سجل التحويلات وملفات MP3، لذلك لا يحذفها التحديث تلقائياً.

## البناء والتحقق

```bash
pnpm build
pnpm typecheck
```

## بيانات اختيارية

- ملفات YouTube cookies لا تُضمّن في المستودع. يمكن إضافتها من واجهة إدارة cookies داخل التطبيق، أو وضع ملف `artifacts/api-server/cookies.txt` محلياً.
- رفع الملفات إلى Internet Archive يحتاج ملف `artifacts/api-server/ia-credentials.json` محلياً. لا ترفع هذا الملف أو cookies إلى GitHub.
- ملفات التحويلات والإعدادات تحفظ محلياً في `artifacts/api-server/data/`، وملفات MP3 في `artifacts/api-server/uploads/`.

## ملاحظات

- يقوم إعداد الخادم بتنزيل نسخة yt-dlp عند أول تشغيل فقط؛ افحص التحديثات من صفحة الإعدادات أو شغّل `gmp3 update-yt-dlp` يدوياً.
- أزلت ملفات Replit ومجلدات المعاينة، وملفات الحالة المحلية وبيانات الاعتماد من نسخة النشر.
