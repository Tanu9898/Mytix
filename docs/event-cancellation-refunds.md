# Event cancel aur refund: kaise kaam karta hai

Last updated: 20 Dec 2026

## Short mein

Organiser dashboard se **Cancel event** dabata hai. Uske baad sab apne aap hota hai:
jinhone ticket kharida tha, unka **poora paisa (booking fee samet)** unke original card par wapas chala jata hai,
aur unhe email aa jaati hai. Kisi ko manually kuch nahi karna padta.

## Cancel kaun kar sakta hai

- **Wahi organiser jisne event banaya hai.** Koi doosra organiser kisi aur ka event cancel nahi kar sakta (backend `checkEventOwnership` check karta hai).
- **Admin**: kisi bhi event ko cancel kar sakta hai.
- Organiser ka account **APPROVED** hona chahiye.
- Show ho jaane ke **12 ghante baad** organiser cancel nahi kar sakta. Tab sirf admin kar sakta hai (taaki hua hua show baad mein refund na ho jaaye).

## Dashboard mein kaise karein

1. Dashboard → Events → event kholo (Edit page).
2. Page ke neeche **Cancel event** section → **Cancel event** button.
3. Confirm box mein dikhta hai: kitne paid orders, kitne tickets, kitna paisa refund hoga.
4. **Reason** likho (kam se kam 10 characters). Ye reason har buyer ki refund email mein jaata hai.
5. `CANCEL` type karo aur **Cancel event and refund** dabao.

Status dropdown mein ab "Cancelled" option nahi hai, taaki koi galti se bina refund ke cancel na kare.
Cancel hone ke baad event edit nahi ho sakta aur dobara publish nahi hota.

## Cancel karne par apne aap kya hota hai

1. Event ka status `CANCELLED` ho jata hai. Event site ki listings se hat jata hai, aur nayi booking band ho jaati hai.
2. Jo seats hold par thi, woh chhoot jaati hain.
3. Har PAID order ka Stripe se **full refund** (ticket price + booking fee).
   - 5 ya kam orders: turant.
   - 5 se zyada: background worker ek-ek order karke karta hai.
4. Order `REFUNDED` aur tickets `CANCELLED` ho jaate hain. QR gate par scan nahi hoga.
5. Buyer ko email: event cancel hua, reason, kitna refund mila, 5–10 business days mein card par dikhega.
6. Organiser ke ledger mein refund ki minus entry ban jaati hai.
7. Audit log mein record banta hai (kisne cancel kiya, kitne refund hue).

## Customer ko kya dikhta hai

- **Email**: cancel notice + refund amount.
- **Website → Orders**: "This event has been cancelled" aur refund ka status (sent / being processed). QR pass ka button chhup jaata hai.
- **Website → Tickets**: "Event cancelled" badge, QR nahi dikhta.
- **Mobile app**: abhi ye notice **nahi** hai (sirf order ka status badalta hai). Baad mein add karna hai.

## Paisa customer tak kab pahunchta hai

Stripe refund turant bhej deta hai, lekin bank ke hisaab se card par dikhne mein **5–10 business days** lagte hain.

## Agar refund fail ho jaaye

- Stripe timeout / network error: job khud dobara try karta hai.
- Har 15 minute mein ek job check karta hai ki kisi cancelled event ka koi order abhi bhi PAID to nahi. Aisa ho to refund dobara chalata hai.
- Ek order ka refund do baar nahi ho sakta (Stripe idempotency key + database lock).

## Dhyan dene wali baatein (zaroori)

1. **Stripe balance**: refund Stripe balance se jaata hai. Agar paisa pehle hi bank mein payout ho chuka hai aur balance kam hai, to Stripe bank se kaatta hai ya refund ruka rehta hai. Stripe mein thoda balance rakho.
2. **Organiser payout**: agar organiser ko pehle hi paisa de diya hai aur phir show cancel hua, to customer ka refund platform ki jeb se jaata hai. Ledger mein minus entry banti hai, lekin organiser se wapas lene ka system abhi nahi hai. **Organiser ko payout show ke baad hi karo.**
3. **Booking fee**: event cancel hone par booking fee bhi wapas jaati hai (Terms page aur Australian Consumer Law ke hisaab se).
4. **Stripe mode**: abhi Stripe TEST mode mein hai. Live karne se pehle ek test event par booking karke cancel karke check karo: Stripe dashboard mein refund dikhe aur email aaye.

## Deploy

- Repo: `github.com/Tanu9898/Mytix`, branch `main`.
- Render backend isi repo se auto-deploy hota hai. Push ke baad deploy hone tak dashboard ka Cancel button error dega (naya endpoint server par nahi hoga).

## Code kahan hai (developers ke liye)

| Kya | File |
| --- | --- |
| Refund engine (Stripe refund, order/ticket update, ledger, email) | `backend/src/modules/admin/refund.service.js` |
| Organiser cancel + preview endpoints | `backend/src/modules/organiser/organiser.controller.js`, `organiser.routes.js` |
| Reason validation, status se CANCELLED hatana | `backend/src/modules/organiser/organiser.schema.js` |
| Cancelled event ka edit block | `backend/src/modules/organiser/organiser.service.js` (`updateEvent`) |
| Background jobs (`event.refund.batch`, `order.refund`, 15 min sweep) | `backend/src/worker.js` |
| Cancel email template | `backend/src/modules/notifications/templates/eventCancellation.js` |
| Dashboard Cancel event button + confirm box | `apps/super-admin/src/app/(dashboard)/events/[id]/edit/page.tsx` |
| Customer orders / tickets notice | `apps/user-web/src/app/orders/page.tsx`, `apps/user-web/src/app/tickets/page.tsx` |

### API

- `GET  /organiser/events/:id/cancel-preview`: paid orders, tickets, refund total.
- `POST /organiser/events/:id/cancel`, body `{ "reason": "..." }`: cancel + full refund (organiser jiska event hai, ya admin).
- `POST /admin/events/:id/cancel`: admin ka purana route, ab ye bhi full refund karta hai.

## Baaki kaam (abhi nahi hua)

- Mobile app ke orders/tickets par "Event cancelled" notice.
- Organiser ko pehle payout ho chuka ho to minus balance wasool karne ka system.
- End-to-end test (TEST mode mein) deploy ke baad.
