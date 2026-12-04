# Tekshiruv va o‘zgarishlar

## Ko‘rilgan aniq muammolar

1. Eski `User` kaliti `(userId, chatId)` edi: bitta odam har guruhda boshqa kolleksiyaga ega. Yangi modelda foydalanuvchi global, inventar `(userId, cardId, count)`.
2. `triggerSpawnInChat` rasmsiz kartalarni ham tanlay olardi: ism yashirilgan va rasmsiz bo‘lgani uchun topish imkonsiz edi. Yangi spawn faqat faol, rasmli kartalardan.
3. Oddiy spawn barcha kartalar orasidan bir xil ehtimolda tanlanardi, e’lon qilingan rarity og‘irliklari ishlatilmasdi. Yangi tanlov mavjud rarity guruhlarini og‘irlik bilan tanlaydi.
4. `triggerGiftInChat` inventarni o‘qib, keyin `save()` qilar edi: parallel o‘zgarishlar bilan eskirgan holat xavfi bor. Tasodifiy avtomatik sovg‘a olib tashlandi; yangi sovg‘alar tasdiqlanadi va tranzaksiyada o‘tadi.
5. Eski konfiguratsiya `findOne` so‘ng `create` edi: birinchi parallel chaqiriqlarda unique-key to‘qnashuvi mumkin. Yangi guruh sozlamasi indekslangan kalitga upsert qilinadi.
6. Profil va ko‘p qo‘shimchalar guruh ichigagina bog‘langan edi. Global profil shaxsiy chatda ham ishlaydi.
7. Tranzaksiyali amallar uchun server turi oldindan tekshirilmasdi. Yangi ishga tushirish replica set/sharded MongoDB talabini tekshiradi.
8. Bitta katta faylda ko‘p qo‘shimcha o‘yinlar va cronlar bor edi. Yangi variantda qatlamlar ajratildi, ortiqcha o‘yinlar va node-cron olib tashlandi.

## Yangi himoyalar

- Tutish, buy/sell, daily, gift/trade bitta DB tranzaksiyasida.
- Takror kelgan update uchun operation ID; 7 kunlik deduplikatsiya yozuvlari.
- Spawn DBda reservation → active; bir guruhda faqat bir spawn.
- Restartdan keyin spawn DBdan o‘qiladi; muddati tugagan yozuvlar tozalanadi.
- Callbackda foydalanuvchi va chat tekshiriladi; admin callbacklar ham himoyalangan.
- Karta o‘chirish o‘rniga arxivlash.
- Bir nusxa uchun DB lease; shu yangi kodning ikkinchi nusxasi rad etiladi. Boshqa eski kod nusxalarini alohida to‘xtatish kerak.
- Token va Mongo URL xato matnida yashiriladi; raw update yoki .env log qilinmaydi.

## Chegaralar

Telegram va MongoDB bitta umumiy tranzaksiyaga kira olmaydi: DB amali bajarilib, javob xabari yuborilmay qolishi mumkin. Natijani `/christmas` yoki `/profile`dan tekshirish kerak. Spawn rasmini yuborish bilan DBni active qilish oralig‘ida jarayon o‘lsa, rasm 60 soniyalik rezervatsiya tugaguncha/yangi xabargacha yaroqsiz qolishi mumkin. Bu karta ikki marta berilishiga sabab bo‘lmaydi.

Mahalliy MongoDB integratsiya test serveri bu muhitda ochilmadi. 15 unit/stub test o‘tdi; haqiqiy Telegram/Atlas integratsiyasi hali tekshirilishi kerak. Testlar ZIPda bor.
