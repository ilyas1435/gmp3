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

رقم الإصدار موجود في `VERSION`، ويمكن عرضه بالأمر:

```bash
pnpm version:show
```

بعد نشر تحديث جديد إلى GitHub، أوقف التطبيق بـ `Ctrl+C` ثم نفّذ:

```bash
pnpm update:cloudshell
pnpm dev
```

يقارن أمر التحديث النسخة المحلية بفرع `main`، ثم يجلب التحديثات ويثبت الاعتماديات. إذا كانت هناك تعديلات محلية على ملفات المشروع، يتوقف بدلاً من الكتابة فوقها. لا يحذف سجل التحويلات أو ملفات MP3 أو ملفات cookies وبيانات الاعتماد المحلية.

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
