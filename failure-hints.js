// Failure-signature scanner for Gradle build output (Electron-free).
//
// After a failed build, main.js feeds the last ~200 log lines through
// summarize() and gets back actionable bilingual hints instead of the bare
// "Gradle exited with code 1". Hints are appended to the build log and shown
// in the result card.

// Ordered by priority — the first few matches win (max 3 reported).
const SIGNATURES = [
  {
    id: 'gradle-version-too-low',
    test: /Minimum supported Gradle version is (\d+(?:\.\d+)*)/,
    en: (m) => `This project's Android Gradle Plugin needs Gradle ${m[1]} or newer. APK Exporter retries automatically with the right version.`,
    fa: (m) => `این پروژه به Gradle نسخه ${m[1]} یا جدیدتر نیاز دارد. APK Exporter به‌طور خودکار با نسخه درست دوباره تلاش می‌کند.`,
  },
  {
    id: 'network-google-maven',
    test: /Could not GET 'https:\/\/dl\.google\.com|Could not HEAD 'https:\/\/dl\.google\.com|Could not resolve com\.android|plugin \[id: 'com\.android/i,
    en: () => "Google's Maven repository (dl.google.com) is unreachable — common on filtered networks. Connect a VPN/proxy and press Build again. Every file that downloads is cached forever, so each retry gets further than the last.",
    fa: () => 'دسترسی به مخزن گوگل (dl.google.com) ممکن نیست — روی شبکه‌های فیلترشده رایج است. VPN یا پروکسی را وصل کنید و دوباره Build بزنید. هر فایلی که دانلود شود برای همیشه ذخیره می‌ماند، پس هر تلاش از قبلی جلوتر می‌رود.',
  },
  {
    id: 'network-generic',
    test: /UnknownHostException|SSLHandshakeException|Connection reset|Connection timed out|Read timed out|Could not resolve all (?:files|artifacts|dependencies)|No such host is known/i,
    en: () => 'A network error interrupted dependency download. Check your internet/VPN/DNS and press Build again — already-downloaded files are cached, so the build resumes from where it stopped.',
    fa: () => 'خطای شبکه دانلود وابستگی‌ها را قطع کرد. اینترنت/VPN/DNS را بررسی کنید و دوباره Build بزنید — فایل‌های دانلودشده ذخیره شده‌اند و بیلد از همان‌جا ادامه می‌یابد.',
  },
  {
    id: 'offline-missing-dep',
    test: /--offline mode|No cached version of .+ available for offline mode/i,
    en: () => 'Offline mode is on but a required dependency is not in the cache yet. Turn off "Offline mode" (or connect once) and retry.',
    fa: () => 'حالت آفلاین فعال است اما یکی از وابستگی‌ها هنوز در کش نیست. «حالت آفلاین» را خاموش کنید (یا یک بار به اینترنت وصل شوید) و دوباره تلاش کنید.',
  },
  {
    id: 'jdk-class-version',
    test: /Unsupported class file major version (\d+)|has been compiled by a more recent version of the Java Runtime/,
    en: () => 'The selected Java version cannot run this Gradle version. Click Recheck in Prerequisites — APK Exporter should pick a compatible JDK automatically; if this persists, clear any manual JDK path.',
    fa: () => 'نسخه جاوای انتخاب‌شده نمی‌تواند این نسخه Gradle را اجرا کند. در بخش Prerequisites دکمه Recheck را بزنید — برنامه باید خودکار JDK سازگار را انتخاب کند؛ اگر ادامه داشت، مسیر دستی JDK را پاک کنید.',
  },
  {
    id: 'agp-requires-java',
    test: /Android Gradle plugin requires Java (\d+) to run/,
    en: (m) => `This project's Android Gradle Plugin needs Java ${m[1]}. APK Exporter's bundled JDK should satisfy this — click Recheck, or clear any manual JDK path in Prerequisites.`,
    fa: (m) => `پلاگین اندروید این پروژه به جاوا ${m[1]} نیاز دارد. JDK همراه برنامه باید کافی باشد — Recheck بزنید یا مسیر دستی JDK را در Prerequisites پاک کنید.`,
  },
  {
    id: 'missing-sdk-package',
    test: /Failed to find target with hash string 'android-(\d+)'|Failed to find Build Tools revision ([\d.]+)|licen[cs]es? (?:have|has) not been accepted/i,
    en: (m) => {
      const what = m[1] ? `Android platform ${m[1]}` : m[2] ? `Build Tools ${m[2]}` : 'an SDK package';
      return `The project needs ${what}, which is not installed in the SDK. APK Exporter bundles platforms 33-36; for anything else, install it via Android Studio's SDK Manager or point the SDK path at a fuller SDK.`;
    },
    fa: (m) => {
      const what = m[1] ? `پلتفرم اندروید ${m[1]}` : m[2] ? `Build Tools ${m[2]}` : 'یکی از بسته‌های SDK';
      return `پروژه به ${what} نیاز دارد که در SDK نصب نیست. برنامه پلتفرم‌های ۳۳ تا ۳۶ را همراه دارد؛ برای بقیه از SDK Manager اندروید استودیو نصب کنید یا مسیر SDK کامل‌تری بدهید.`;
    },
  },
  {
    id: 'sdk-location',
    test: /SDK location not found/i,
    en: () => 'Gradle could not find the Android SDK. Click Recheck in Prerequisites so APK Exporter re-writes local.properties with the right SDK path.',
    fa: () => 'Gradle نتوانست Android SDK را پیدا کند. در Prerequisites دکمه Recheck را بزنید تا مسیر SDK دوباره در local.properties نوشته شود.',
  },
  {
    id: 'out-of-memory',
    test: /OutOfMemoryError|Java heap space|GC overhead limit exceeded|Metaspace/,
    en: () => 'The build ran out of memory. Add (or raise) org.gradle.jvmargs=-Xmx4096m in the project\'s gradle.properties and retry.',
    fa: () => 'حافظه بیلد تمام شد. در فایل gradle.properties پروژه مقدار org.gradle.jvmargs=-Xmx4096m را اضافه (یا بیشتر) کنید و دوباره تلاش کنید.',
  },
  {
    id: 'agp-namespace',
    test: /Namespace not specified|namespace is not specified/i,
    en: () => "The project was written for an older Android Gradle Plugin (missing `namespace` in build.gradle). Add `namespace \"your.package\"` inside the android { } block of the app module, or open the project once in Android Studio and let it migrate.",
    fa: () => 'پروژه برای نسخه قدیمی‌تر پلاگین اندروید نوشته شده (namespace در build.gradle ندارد). داخل بلوک { } android در ماژول app خط namespace "your.package" را اضافه کنید، یا پروژه را یک بار در اندروید استودیو باز کنید تا خودش مهاجرت دهد.',
  },
  {
    id: 'compile-error',
    test: /Compilation failed|error: |e: .+\.kt:\d+/,
    en: () => "The project's own source code failed to compile — this is a code error in the project, not a setup problem. Check the lines above for the file and line number.",
    fa: () => 'کد خود پروژه کامپایل نشد — این خطای کدنویسی پروژه است، نه مشکل تنظیمات. در خطوط بالا نام فایل و شماره خط را ببینید.',
  },
];

// Scan the captured tail of a failed build. Returns up to `max` matched
// hints: [{ id, en, fa }].
function summarize(tailText, max = 3) {
  const text = String(tailText || '');
  const hints = [];
  for (const sig of SIGNATURES) {
    const m = text.match(sig.test);
    if (!m) continue;
    hints.push({ id: sig.id, en: sig.en(m), fa: sig.fa(m) });
    if (hints.length >= max) break;
  }
  return hints;
}

// Extract the retry version from the "Minimum supported Gradle version" error
// (used by main.js for the one automatic retry). Null when not present.
function requiredGradleVersion(tailText) {
  const m = String(tailText || '').match(/Minimum supported Gradle version is (\d+(?:\.\d+)*)/);
  return m ? m[1] : null;
}

const STALL_HINT = {
  id: 'stall',
  en: '[hint] No output for 3 minutes. If this is the first build, Gradle may be downloading dependencies on a slow/filtered connection — it will resume or fail with details. Cancelling is safe: downloaded files stay cached.',
  fa: '[راهنما] سه دقیقه است خروجی جدیدی نیامده. اگر اولین بیلد است، احتمالاً Gradle در حال دانلود وابستگی‌ها روی اینترنت کند/فیلترشده است — یا ادامه می‌دهد یا با جزئیات خطا متوقف می‌شود. لغو کردن هم امن است: فایل‌های دانلودشده در کش می‌مانند.',
};

module.exports = { SIGNATURES, summarize, requiredGradleVersion, STALL_HINT };
