import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: 'How Mytix collects, uses, shares and protects your personal information.',
};

const SECTIONS: { title: string; paragraphs?: string[]; items?: string[] }[] = [
  {
    title: '1. About this policy',
    paragraphs: [
      'This policy explains how Mytix ("we", "us") handles personal information when you use our website, our mobile app or a ticket bought through us.',
    ],
  },
  {
    title: '2. Information we collect',
    items: [
      'Account details: your name, email address, phone number if you provide it, and a hashed version of your password. We never store your password in readable form.',
      'Orders and tickets: the events, ticket types and seats you book, the names and email addresses of attendees, order amounts and refunds.',
      'Payment details: payments are processed by Stripe. We do not store your card number. We keep the payment reference, amount, card brand and card country.',
      'Entry records: when and at which gate a ticket was scanned.',
      'Organiser details: if you sell tickets with us, your business name, ABN, contact details and payout details.',
      'Technical data: information such as IP address and request logs, used for security and to fix problems.',
    ],
  },
  {
    title: '3. Signing in with Google',
    paragraphs: [
      'If you choose "Continue with Google", Google shares your name, email address, profile picture link and a Google account identifier with us. We store your name, email address and that identifier so we can create your account and sign you in. We do not store your profile picture.',
      'We do not receive your Google password, and we do not access your Gmail, contacts, calendar or files. We do not sell Google user data, and we do not use it for advertising. You can remove the connection at any time in your Google Account settings.',
    ],
  },
  {
    title: '4. How we use your information',
    items: [
      'To create and secure your account.',
      'To process bookings, payments and refunds, and to deliver your tickets.',
      'To send service emails such as order confirmations and account notices.',
      'To check tickets at the venue and prevent fraud.',
      'To answer your support requests and meet our legal obligations.',
    ],
  },
  {
    title: '5. Who we share it with',
    items: [
      'Event organisers and their entry staff, who receive attendee and booking details for their own events.',
      'Service providers who run parts of our platform: Stripe (payments), Resend (email), Supabase (database and file storage), Render and Vercel (hosting), and Google (sign-in).',
      'Authorities, where the law requires it.',
    ],
    paragraphs: ['We do not sell your personal information.'],
  },
  {
    title: '6. Overseas storage',
    paragraphs: [
      'Some of our service providers store or process information outside Australia, including in the United States and South Korea.',
    ],
  },
  {
    title: '7. Cookies and browser storage',
    paragraphs: [
      'We use cookies and browser storage to keep you signed in and to complete your checkout. Google and Stripe may set their own cookies when you use Google sign-in or make a payment.',
    ],
  },
  {
    title: '8. Keeping and deleting your information',
    paragraphs: [
      'You can delete your account from your profile page. We then remove your name, email address, phone number, password and Google connection from your account. We keep order, ticket and payment records, which can include attendee names and email addresses, where we need them for accounting, refunds, disputes or legal obligations.',
    ],
  },
  {
    title: '9. Your rights',
    paragraphs: [
      'You can ask to see or correct the personal information we hold about you, or make a privacy complaint, by emailing us. If you are not satisfied with our response, you can contact the Office of the Australian Information Commissioner at oaic.gov.au.',
    ],
  },
  {
    title: '10. Changes to this policy',
    paragraphs: ['If we change this policy we will publish the new version on this page and update the date above.'],
  },
];

export default function PrivacyPage() {
  return (
    <main className="container-page py-12 sm:py-16">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">Privacy Policy</h1>
        <p className="mt-3 text-sm text-muted">Last updated: 29 December 2026</p>

        <div className="mt-10 space-y-10">
          {SECTIONS.map((section) => (
            <section key={section.title}>
              <h2 className="text-xl font-bold text-ink">{section.title}</h2>
              {section.items && (
                <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed text-muted">
                  {section.items.map((item) => <li key={item}>{item}</li>)}
                </ul>
              )}
              {section.paragraphs?.map((text) => (
                <p key={text} className="mt-3 leading-relaxed text-muted">{text}</p>
              ))}
            </section>
          ))}

          <section>
            <h2 className="text-xl font-bold text-ink">11. Contact us</h2>
            <p className="mt-3 leading-relaxed text-muted">
              Email <a href="mailto:support@mytix.com.au" className="font-semibold text-ink underline">support@mytix.com.au</a>
              {' '}or use our <Link href="/contact" className="font-semibold text-ink underline">contact page</Link>.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
