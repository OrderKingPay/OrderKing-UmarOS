import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Utensils,
  Calendar,
  ChevronRight,
  Store,
  ShieldCheck,
  MapPin,
} from "lucide-react";
import { CustomerShell } from "@/components/market/shell";
import { useLocationStore } from "@/lib/stores/location";
import type { RestaurantCard } from "@/lib/market-types";
import { KitchenCard } from "@/components/market/restaurant-card";

export const Route = createFileRoute("/dining")({
  component: DiningPage,
});

function DiningPage() {
  const location = useLocationStore((s) => s.location);

  const list = useQuery({
    queryKey: ["dining-restaurants", location?.zoneId ?? "", location?.lat ?? 0, location?.lng ?? 0],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("lat", String(location?.lat ?? 0));
      params.set("lng", String(location?.lng ?? 0));
      if (location?.zoneId) params.set("zoneId", location.zoneId);
      const res = await fetch(`/api/search?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return Array.isArray(data?.restaurants) ? (data.restaurants as RestaurantCard[]) : [];
    },
    staleTime: 60_000,
  });

  const restaurants = list.data ?? [];

  return (
    <CustomerShell>
      <div className="min-h-screen bg-gradient-to-b from-orange-500/10 via-white to-orange-50/20 dark:from-zinc-950 dark:via-zinc-900 dark:to-zinc-950 pb-28 px-3 sm:px-6 py-6">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Header Banner */}
          <div className="relative rounded-3xl overflow-hidden border border-orange-400/30 bg-zinc-950 text-white shadow-xl p-6 sm:p-10">
            <div className="absolute inset-0 bg-gradient-to-r from-black/90 via-black/60 to-transparent z-10" />
            <img
              src="https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1200&q=80"
              alt="Dining Out"
              loading="lazy"
              decoding="async"
              className="absolute inset-0 size-full object-cover opacity-50"
            />
            <div className="relative z-20 max-w-xl space-y-3">
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1.5 rounded-full bg-orange-400/20 border border-orange-400/40 px-3 py-1 text-xs font-black text-orange-300">
                  <Utensils className="size-3.5 text-orange-400" />
                  OrderKing Dining Out
                </span>
              </div>
              <h1 className="font-display text-2xl sm:text-4xl font-black text-white tracking-tight">
                Book a table
              </h1>
              <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                Choose a restaurant in {location?.zoneName || location?.cityName || "your area"} to request a dine-in table.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <Link
                  to="/"
                  className="rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-white px-4 py-2 text-xs font-bold transition backdrop-blur-md inline-flex items-center"
                >
                  Switch to Delivery
                </Link>
              </div>
            </div>
          </div>

          {/* Live Restaurants Available for Table Requests */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg sm:text-xl font-black text-zinc-900 dark:text-zinc-50">
                  Available Restaurants
                </h2>
                <p className="text-xs text-muted flex items-center gap-1 mt-0.5">
                  <MapPin className="size-3.5 text-orange-600" />
                  <span>{location?.zoneName || location?.cityName || "Select a location to view nearby restaurants"}</span>
                </p>
              </div>
              <span className="text-xs font-semibold text-muted">{restaurants.length} listed</span>
            </div>

            {list.isPending ? (
              <div className="grid gap-4 md:grid-cols-2">
                {Array.from({ length: 2 }).map((_, i) => (
                  <div key={i} className="h-56 rounded-2xl border border-stone-200 bg-white animate-pulse" />
                ))}
              </div>
            ) : restaurants.length > 0 ? (
              <div className="grid gap-4 sm:gap-6 md:grid-cols-2">
                {restaurants.map((restaurant) => (
                  <KitchenCard key={restaurant.id} restaurant={restaurant} />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-border bg-surface p-6 text-center space-y-3">
                <Calendar className="size-7 text-orange-600 mx-auto" />
                <h3 className="text-sm font-bold text-fg">No dine-in restaurants listed in this area yet</h3>
                <p className="text-xs text-muted max-w-md mx-auto">
                  Switch your delivery location from the top bar or browse food delivery menus.
                </p>
                <div className="flex flex-wrap justify-center gap-3 pt-1">
                  <Link
                    to="/"
                    className="inline-flex items-center gap-1 text-xs font-bold text-orange-600 hover:underline"
                  >
                    <span>Browse Food Delivery</span>
                    <ChevronRight className="size-3" />
                  </Link>
                  <a
                    href="https://partner.orderkingpay.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-bold text-muted hover:text-fg hover:underline"
                  >
                    <Store className="size-3.5" />
                    <span>Restaurant Partner Portal</span>
                  </a>
                </div>
              </div>
            )}
          </section>

          <div className="flex items-center gap-2 text-xs text-muted px-1">
            <ShieldCheck className="size-4 text-emerald-600 shrink-0" />
            <span>Table requests are confirmed directly by the restaurant through the OrderKing Partner Portal.</span>
          </div>
        </div>
      </div>
    </CustomerShell>
  );
}
