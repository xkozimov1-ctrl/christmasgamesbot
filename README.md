# Christmas Games Bot 2

Node.js + MongoDB. Interfeys o‘zbekcha, mavzu Christmas. Telegram chatida ishlaydi, Mini App talab qilmaydi.

## Nimalar bor?

- Guruhdagi mazmunli xabarlar soniga qarab rasmli qahramon chiqishi; 7 daqiqa ichida ismini topish.
- `/catch`, `/guess`, `/grab`, `/collect`, `/hunt`, `/santa`, `/protecc` aliaslari. To‘liq ism, kamida 3 belgili alohida ism, teskari so‘z tartibi va admin kiritgan taxalluslar qabul qilinadi.
- Barcha guruhlarda bitta kolleksiya: `/christmas` (`/harem`, `/collection`), 4 kartali sahifalar, rasmni tanlash, rarity filtri, `/fav ID` muqova.
- Boshqa odam xabariga Reply qilib `/christmas` — uning kolleksiyasi. Menyuni faqat ochgan odam boshqaradi.
- `/cards [matn]`, `/findcard matn`, `/card ID`, `/check ID`, `/profile`, `/balance`.
- `/daily` yoki `/dailygift`: har 24 soatda 75 coin. Tutishda rarityga qarab bonus.
- `/shop [sahifa]`, `/buy ID`: aniq karta, aniq narx. Tasodifiy sandiq yo‘q.
- `/sell ID`, `/sell_dupes`: ikkinchisi har turdan bitta nusxani saqlaydi. Sotish qiymati tutish bonusining 4 barobari.
- `/gift ID`: oluvchining xabariga Reply; jo‘natuvchi tasdiqlaydi.
- `/trade mening_ID uning_ID`: oluvchining xabariga Reply; oluvchi tasdiqlaydi. Jo‘natuvchi bekor qila oladi. Taklif 15 daqiqa amal qiladi, kartalar qabul paytida qayta tekshiriladi.
- `/top`, `/collectors`, `/rank`: global reyting, avval xilma-xillik, keyin nusxalar soni.
- `/spawnstatus`, `/setspawn 80` (`/ctime`), `/pause`, `/resume` — guruh sozlamalari; o‘zgartirish faqat guruh adminiga.
- Inline rejim: `@bot_username qidiruv` bilan o‘z kolleksiyangizdagi kartalarni yuborish.
- Bot egasiga shaxsiy chatda `/admin`: statistika, kartalar, guruhlar, xatolar, yo‘riqnoma.

Auksion, foydalanuvchilar bozori, sandiqlar, craft, Secret Santa, quiz, Grinch, snowstorm, wishlist, haftalik quest, chat faolligi uchun kunlik avtomatik mukofot va ommaviy xabar tarqatish olib tashlangan. Ularning o‘rniga asosiy kolleksiya o‘yini qoldirilgan. Coinlar faqat o‘yin ichida ishlaydi.

## Ishga tushirish — Windows PowerShell

Node.js 22 yoki yangiroq va MongoDB Atlas (yoki replica set) kerak. Oddiy standalone MongoDB tranzaksiyalarni qo‘llamagani uchun bot uni boshida rad etadi.

ZIPni oching, `christmas-games` papkasida terminalni oching:

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
```

`.env` ga `BOT_TOKEN`, `MONGO_URL` va o‘zingizning raqamli Telegram `ADMIN_IDS` qiymatingizni yozing. Bir nechta admin vergul bilan ajratiladi. Eski `ADMIN_ID` ham qo‘llanadi. Token va parolni hech kimga yubormang.

`MONGO_URL` oxirida oldingi botdagi aynan o‘sha baza nomini ishlating. `MONGO_DB` berilsa URLdagi nomni almashtiradi. Atlasda foydalanuvchiga bazada o‘qish/yozish va index yaratish huquqi, server IP manziliga ulanish ruxsati kerak.

Yangi, bo‘sh baza bo‘lsa:

```powershell
npm start
```

Botga `/start`, so‘ng `/admin` yozing. BotFather’da guruhning oddiy xabarlarini olish uchun `/setprivacy` → bot → Disable qiling va botni guruhga qayta qo‘shing; yoki guruhda botni admin qiling. Rasm va xabar yuborishga ruxsat bo‘lsin. Inline qidiruv uchun `/setinline` ni yoqing.

Faqat bitta nusxani ishga tushiring. Bu loyiha doimiy Node jarayoni va long polling ishlatadi: doimiy server, kompyuter yoki konteyner uchun. Vercel serverless uchun tayyorlanmagan. `Dockerfile` kiritilgan. `/health` faqat xizmat va DB tayyor bo‘lsa 200 qaytaradi.

## Eski ChristmasGamesBot bazasini saqlab o‘tish

Yangi `index.js`ni eski faylning o‘rniga yolg‘iz tashlamang — butun yangi loyiha kerak.

1. Eski botning barcha ishlayotgan nusxalarini to‘xtating. Baza backup nusxasini oling.
2. Yangi `.env`ga aynan eski bot tokeni va baza ulanishini yozing. Telegram `file_id` shu botga bog‘langan; boshqa bot tokenida eski rasmlar ishlamasligi mumkin.
3. `.env`da `LEGACY_BOT_STOPPED=yes` qiling.
4. `npm run migrate` bajaring. Natija muvaffaqiyatli bo‘lmasa `npm start` qilmang; xatoni tuzating va migratsiyani qayta bajaring.
5. `npm start` bajaring. `/profile`, `/christmas`, `/cards` bilan tekshiring. Keyin guruhga qayting.

Migratsiya eski `cards`, `users`, `chatcounters`, `marketlistings`, `christmasfeatures` collectionlarini O‘QIB, `cg2_...` collectionlariga yozadi. Eski yozuvlarni o‘chirmaydi. Har eski hujjatga doimiy ko‘chirish belgisi qo‘yilgani uchun qayta bajarish kartalarni qayta qo‘shmaydi. Har guruhdagi kartalar nusxalari va coinlar yig‘iladi; eng so‘nggi kunlik bonus vaqti olinadi. Rasmsiz katalog kartalari arxivlanadi. Tugallanmagan bozor lotlari egasiga qaytadi; ochiq auksion kartasi sotuvchiga, band coinlar taklif egasiga qaytadi. Eski faol spawnlar va almashuv takliflari ko‘chmaydi. Eski sevimli karta, parchalar, quest va mini-o‘yin holatlari ko‘chmaydi. Eski yozuvlar backup sifatida qoladi.

Migratsiyadan keyin eski va yangi botni bir bazada parallel ishlatmang. Yangi botda o‘ynalgandan keyin eski botni yoqish yangi o‘zgarishlarni eski bazaga qaytarmaydi. Bu skript yuborilgan `index(4).js` sxemasiga mos; ZIPdagi Python bot bazasini import qilmaydi.

## Kartalarni qo‘shish va admin boshqaruvi

Shaxsiy chatda `/addcard`, keyin rasmni Photo tarzida yuboring. Caption:

```text
santa | Santa Claus | rare | Christmas | qorbobo,santa
```

Format: `ID | Ism | rarity | Seriya | taxallus1,taxallus2`. Taxalluslar ixtiyoriy. ID lotincha kichik harf/raqam/underscore, 1–32 belgi. Rarity: `common`, `uncommon`, `rare`, `legendary`, `limited`, `mythic`.

- `/editcard santa`: rasm va captionni almashtirish; captionsiz rasm yuborilsa faqat rasm yangilanadi. ID o‘zgarmaydi.
- `/archive santa`, `/restore santa`: spawn va do‘konda yashirish/qaytarish; eski egalaridagi nusxalar saqlanadi.
- `/price santa 200`: do‘kon narxi; `0` — sotuvdan olish. Qayta sotish qiymatidan past narx rad etiladi.
- `/spawn -1001234567890`: guruhga sinov kartasi. Faol karta borida ikkinchisi chiqmaydi.
- `/group -1001234567890 pause` yoki `resume`.
- `/credit 123456789 100`, `/grant 123456789 santa`: oldin botga kirgan foydalanuvchiga berish.
- `/cancel`: karta kiritishni bekor qilish. Kiritish holati 10 daqiqada eskiradi.

Demo kartalar kiritilmagan. Rasmlarni o‘zingiz yuklang yoki eski bazadan ko‘chiring. Ismga kirillcha taxallus kiritsangiz kirillcha javob ham taniladi; avtomatik kirill-lotin transliteratsiyasi yo‘q.

## Testlar

```powershell
npm run check
npm test
npm run test:integration
```

`npm test`: tashqi xizmatlarsiz mantiq va Telegram marshrutlari testlari; Telegram javoblari stub bilan almashtirilgan. `test:integration`: haqiqiy vaqtinchalik MongoDB replica set ishga tushiradi (birinchi safar MongoDB binary yuklaydi). Parallel tutish, balans, daily, sovg‘a, almashuv, spawn, migratsiya tekshiriladi.

Muhit mahalliy MongoDBni ishga tushira olmasa, alohida test MongoDB replica setini `TEST_MONGO_URL` environment o‘zgaruvchisida bering. Test tasodifiy nomli `cg_test_...` baza yaratadi va tugaganda shu test bazasini o‘chiradi. Production hisobidan foydalanmang.

Bu tayyorlash muhitida `npm run check` va 15 ta `npm test` testi o‘tdi. Integratsion suite MongoDB jarayonining `Operation not permitted` xatosi tufayli boshlanmadi. Real Telegram tokeni/Atlas bilan end-to-end sinov bajarilmadi. Shu sababli mutlaq “xatosiz” kafolati berilmaydi.

## Tuzilma

- `index.js`: konfiguratsiya, ulanish, bir nusxa qulfi, health endpoint, yopilish.
- `src/bot.js`: buyruqlar, rasmli menyular, admin panel, inline qidiruv.
- `src/store.js`: tranzaksiyalar, inventar, spawn, iqtisod.
- `src/core.js`: tekshirish, ism mosligi, filtrlash, spam cheklovi.
- `src/migrate.js`, `scripts/migrate.js`: eski bazadan o‘tish.
- `test/`: unit, marshrut va integratsiya testlari.

AoiWaifuBot ZIPidan xatti-harakatlar namuna sifatida o‘rganildi; Python kodi va rasmlar distributivga ko‘chirilmagan. Node.js yechimi qayta yozilgan.
