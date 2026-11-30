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

هذا إعداد لمرة واحدة: يثبت `pnpm@10.26.1` داخل `~/.local` أو يعيد استخدامه من `~/.local/node_modules/.bin/pnpm`، ويربطه إلى `~/.local/bin/pnpm`، ويضيف `~/.local/bin` إلى `PATH` في `~/.bashrc`. كما يجهز `~/.customize_environment` لإعادة تثبيت `ffmpeg` و`aria2` تلقائيًا عند إقلاع Cloud Shell. بعد إغلاق Cloud Shell وفتحه مجددًا، شغّل `gmp3 start` فقط.

إذا كانت لديك نسخة قديمة لا تجد `pnpm`، أو ظهرت رسالة `Permission denied` عند استدعاء `gmp3`، نفّذ هذه الخطوات مرة واحدة:

```bash
cd ~/gmp3
git config core.fileMode false
git pull --ff-only origin main
mkdir -p ~/.local/bin
if [ -x ~/.local/node_modules/.bin/pnpm ]; then ln -sf ~/.local/node_modules/.bin/pnpm ~/.local/bin/pnpm; fi
export PATH="$HOME/.local/bin:$PATH"
./gmp3 install
source ~/.bashrc
gmp3 start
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

الإصدار الحالي هو `1.0.24`. لتحديث التطبيق:

```bash
gmp3 update
```

يمكن فحص إصدار التطبيق وyt-dlp من صفحة الإعدادات. زر تحديث التطبيق ينسخ الأمر `gmp3 update`؛ أوقف التطبيق أولاً بـ `Ctrl+C` ثم نفّذ الأمر في Cloud Shell. زر تحديث yt-dlp ينسخ الأمر `gmp3 update-yt-dlp`، ويمكن تشغيله أثناء عمل التطبيق؛ التنزيلات الجديدة تستخدم النسخة بعد اكتمال التحديث. لا تشغّل صفحة الويب أوامر نظام مباشرة.

يقارن أمر التحديث النسخة المحلية بفرع `main`، ثم يجلب التحديثات ويثبت الاعتماديات وينظف الملفات القابلة لإعادة الإنشاء. إذا كانت هناك تعديلات محلية على ملفات المشروع، يتوقف بدلاً من الكتابة فوقها.

تبدأ قوائم التشغيل بالتنزيل الكامل تلقائياً افتراضياً. يمكن تغيير ذلك من الإعدادات المتقدمة إلى مراجعة المسارات واختيار المطلوب. كما يمكن ضبط عدد قوائم التشغيل المعالجة بالتوازي من 1 إلى 4؛ الافتراضي 2 لتوازن السرعة مع موارد Google Cloud Shell.

التنظيف يحذف مخرجات البناء وملفات TypeScript المؤقتة وذاكرة Vite وملفات yt-dlp غير المكتملة، ثم يحذف حزم pnpm القديمة غير المستخدمة. لا يحذف سجل التحويلات أو ملفات MP3 أو ملفات cookies وبيانات الاعتماد المحلية. عدد فيديوهات القناة يقبل أي عدد صحيح موجب دون سقف ثابت، ويحتفظ بالقيمة أثناء الكتابة. أمر `pnpm store prune` ينظف ذاكرة pnpm المشتركة فقط؛ إذا احتاج مشروع آخر إلى حزمة محذوفة من الذاكرة المؤقتة فسيعيد تنزيلها، ولا يحذف ملفات المشروع نفسه. لتنفيذ التنظيف يدوياً:

```bash
pnpm clean:generated
```

إذا بقي استخدام القرص مرتفعاً، افحص أين تذهب المساحة قبل حذف أي ملفات يدوياً:

```bash
du -h -d 1 "$HOME" 2>/dev/null | sort -h
du -sh "$HOME/gmp3/node_modules" "$(pnpm store path)" "$HOME/gmp3/artifacts/api-server/data" "$HOME/gmp3/artifacts/api-server/uploads" 2>/dev/null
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
