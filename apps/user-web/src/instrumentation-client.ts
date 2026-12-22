import { installBackGuard } from '@/lib/backGuard';

// Must run before the Next.js router adds its popstate listener.
installBackGuard();
