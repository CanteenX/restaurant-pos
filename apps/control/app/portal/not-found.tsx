import Link from 'next/link';
import { AuthLayout } from '@/components/auth-layout';
import { controlButtonVariants as buttonVariants } from '@nventra/ui/components/button';

export default function PortalNotFound() {
  return <AuthLayout product="Customer portal" title="Portal page not found"
    description="Check the address or return to your customer portal.">
    <Link href="/portal" className={buttonVariants({ size: 'lg', className: 'w-full' })}>Back to customer portal</Link>
  </AuthLayout>;
}
