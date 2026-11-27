# gmp3

واجهة لتحويل روابط YouTube ومصادر yt-dlp إلى ملفات MP3، مع دعم قوائم التشغيل وسجل التحويلات. هذه النسخة مُعدّة للتشغيل في Google Cloud Shell.

## المتطلبات

- Google Cloud Shell أو Ubuntu/Debian
- Node.js 20 أو أحدث
- pnpm 10
- Python 3
- `ffmpeg` و`aria2`

## التشغيل في Google Cloud Shell

بعد استنساخ المستودع:

```bash
cd gmp3
./scripts/cloudshell-setup.sh
pnpm dev
```

افتح **Web Preview** واختر المنفذ **8080**. الواجهة تمرر طلبات `/api` إلى الخادم المحلي على المنفذ 8081، لذلك لا تحتاج إلى فتح منفذ ثانٍ في المتصفح.

إذا كان أحد المنفذين مستخدماً، حدّد منفذين آخرين قبل التشغيل، مثلاً: `GMP3_WEB_PORT=3000 GMP3_API_PORT=3001 pnpm dev`.

لإيقاف التطبيق، اضغط `Ctrl+C` في الطرفية التي تشغّله.

## معرفة الإصدار وتحديثه

رقم الإصدار الحالي موجود في `VERSION` ويظهر أعلى الموقع. ويمكن عرضه بالأمر:

```bash
pnpm version:show
```

للانتقال مرة واحدة من الإصدار `1.0.1` إلى الإصدار الحالي `1.0.2`، أوقف التطبيق بـ `Ctrl+C` ثم نفّذ:

```bash
git pull --ff-only origin main
pnpm install --frozen-lockfile
pnpm clean:generated
pnpm dev
```

بعد هذا الانتقال، استخدم أمر التحديث المختصر للإصدارات القادمة:

```bash
pnpm update:cloudshell
pnpm dev
```

يقارن أمر التحديث النسخة المحلية بفرع `main`، ثم يجلب التحديثات ويثبت الاعتماديات وينظف الملفات القابلة لإعادة الإنشاء. إذا كانت هناك تعديلات محلية على ملفات المشروع، يتوقف بدلاً من الكتابة فوقها.

التنظيف يحذف مخرجات البناء وملفات TypeScript المؤقتة وذاكرة Vite وملفات yt-dlp غير المكتملة، ثم يحذف حزم pnpm القديمة غير المستخدمة. لا يحذف سجل التحويلات أو ملفات MP3 أو ملفات cookies وبيانات الاعتماد المحلية. أمر `pnpm store prune` ينظف ذاكرة pnpm المشتركة فقط؛ إذا احتاج مشروع آخر إلى حزمة محذوفة من الذاكرة المؤقتة فسيعيد تنزيلها، ولا يحذف ملفات المشروع نفسه. لتنفيذ التنظيف يدوياً:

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

- يقوم إعداد الخادم بتنزيل نسخة yt-dlp عند أول تشغيل؛ يلزم اتصال بالإنترنت.
- أزلت ملفات Replit ومجلدات المعاينة، وملفات الحالة المحلية وبيانات الاعتماد من نسخة النشر.
