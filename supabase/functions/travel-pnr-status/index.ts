import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

interface PnrRequest {
  pnrNumber: string;
  mode: "TRAIN" | "FLIGHT";
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { pnrNumber, mode } = (await req.json()) as PnrRequest;
    if (!pnrNumber || !mode) {
      return new Response(
        JSON.stringify({ error: "Missing pnrNumber or mode parameter." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const cleanPnr = pnrNumber.toUpperCase().trim();
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // 1. Check local cache first to minimize external latency and rate limits
    const { data: cached } = await supabase
      .from("pnr_live_cache")
      .select("*")
      .eq("pnr_number", cleanPnr)
      .single();

    if (cached && new Date().getTime() - new Date(cached.updated_at).getTime() < 1000 * 60 * 15) {
      return new Response(JSON.stringify(cached), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 2. Fetch live data from upstream carrier/IRCTC API connector
    let liveResult: any = null;

    if (mode === "TRAIN") {
      const railApiKey = Deno.env.get("RAIL_API_KEY") || "";
      if (!railApiKey) {
        return new Response(
          JSON.stringify({ error: "RAIL_API_KEY is not configured for live PNR status lookup." }),
          { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const railApiUrl = `https://irctc-indian-railways-pnr-status.p.rapidapi.com/getPNRStatus/${cleanPnr}`;
      
      const upstreamRes = await fetch(railApiUrl, {
        headers: {
          "X-RapidAPI-Key": railApiKey,
          "X-RapidAPI-Host": "irctc-indian-railways-pnr-status.p.rapidapi.com",
        },
      });

      if (!upstreamRes.ok) {
        throw new Error(`IRCTC upstream responded with status ${upstreamRes.status}`);
      }

      const raw = await upstreamRes.json();
      if (!raw || (!raw.trainNumber && !raw.trainName && !Array.isArray(raw.passengerList))) {
        return new Response(
          JSON.stringify({ error: "PNR status record not found from upstream rail provider." }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      
      // Transform raw IRCTC response into standardized structure without fabricated defaults
      liveResult = {
        pnr_number: cleanPnr,
        mode: "TRAIN",
        carrier_name: raw.trainName || null,
        carrier_number: raw.trainNumber || null,
        origin_code: raw.boardingStation || null,
        origin_name: raw.boardingStationName || null,
        destination_code: raw.reservationUpTo || null,
        destination_name: raw.destinationStationName || null,
        departure_time_iso: raw.departureTime || null,
        arrival_time_iso: raw.arrivalTime || null,
        chart_prepared: Boolean(raw.chartPrepared),
        platform_or_gate: raw.platformNumber ? `PF-${raw.platformNumber}` : null,
        coach_position: raw.coachPosition || null,
        passengers: (raw.passengerList || []).map((p: any) => ({
          seatNumber: p.seatNumber || null,
          bookingStatus: p.bookingStatus || null,
          currentStatus: p.currentStatus || null,
          confirmationProbabilityPct: p.predictionPercentage ? Number(p.predictionPercentage) : null,
        })),
        updated_at: new Date().toISOString(),
      };
    } else {
      // FLIGHT GDS / CRS upstream lookup
      const aviationApiKey = Deno.env.get("AVIATION_STACK_API_KEY") || "";
      if (!aviationApiKey) {
        return new Response(
          JSON.stringify({ error: "AVIATION_STACK_API_KEY is not configured for live flight tracking." }),
          { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      const flightApiUrl = `https://api.aviationstack.com/v1/flights?access_key=${encodeURIComponent(aviationApiKey)}&flight_iata=${encodeURIComponent(cleanPnr)}`;

      const upstreamRes = await fetch(flightApiUrl);
      if (!upstreamRes.ok) {
        throw new Error(`Aviation upstream responded with status ${upstreamRes.status}`);
      }
      const raw = await upstreamRes.json();
      const flight = raw?.data?.[0];
      if (!flight) {
        return new Response(
          JSON.stringify({ error: "No live flight record found for this flight designator." }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      liveResult = {
        pnr_number: cleanPnr,
        mode: "FLIGHT",
        carrier_name: flight?.airline?.name || null,
        carrier_number: flight?.flight?.iata || cleanPnr,
        origin_code: flight?.departure?.iata || null,
        origin_name: flight?.departure?.airport || null,
        destination_code: flight?.arrival?.iata || null,
        destination_name: flight?.arrival?.airport || null,
        departure_time_iso: flight?.departure?.scheduled || null,
        arrival_time_iso: flight?.arrival?.scheduled || null,
        chart_prepared: Boolean(flight?.flight_status),
        platform_or_gate: flight?.departure?.gate || null,
        coach_position: null,
        passengers: [],
        updated_at: new Date().toISOString(),
      };
    }

    // 3. Upsert into pnr_live_cache
    await supabase.from("pnr_live_cache").upsert(liveResult);

    return new Response(JSON.stringify(liveResult), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : "Internal PNR Gateway Error";
    return new Response(JSON.stringify({ error: errorMsg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
