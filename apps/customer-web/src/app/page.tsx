import { ApiStatus } from '@/components/api-status';

export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="pl-[0.35em] text-4xl tracking-[0.35em] text-navy">TASKERRR</h1>
      <div className="h-0.5 w-16 bg-gold" />
      <p className="text-lg text-muted italic">Rides and errands, handled with care.</p>
      <ApiStatus />
    </main>
  );
}
