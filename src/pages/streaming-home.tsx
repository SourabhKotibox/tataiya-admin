import { useState, useEffect, useRef, Fragment, useMemo, useCallback } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useSettings } from "@/contexts/SettingsContext";
import { useTheme } from "next-themes";
import { getImageUrl, useGetPublicAds, recordAdInteraction } from "@/lib/api-client";
import { HomeBannerAd, GoogleAdsenseBanner, PlayerPrerollAd } from "@/components/AdComponents";
import {
  Play, Pause, Search, ChevronLeft, ChevronRight, X,
  ChevronDown, User, Star, Plus, Info, Film, Tv, Music, Headphones, Video,
  TrendingUp, Flame, Sparkles, Smartphone, Lock, Crown, Bell,
  Loader2, Clock, Check, EyeOff, AlertCircle, ListPlus, Send, Eye, Clapperboard, Bookmark,
  Volume2, VolumeX, ExternalLink, SkipForward,
} from "lucide-react";
import {
  useGetWebHome, useGetWebBrowse, loginClient, registerClient, sendOtpClient, verifyOtpClient, logoutAppUser, useGetPages,
  useGetGenres, useGetPublicNotifications, useGetWebSubscriptionPlans,
  useGetWatchHistory, useGetSections, useGetWebAllContent, getAppProfile,
  useGetWishlist, useToggleWishlist,
} from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { WebsiteReviews } from "@/components/WebsiteReviews";
import { LandscapeCard, PortraitCard } from "@/components/ContentCard";
import Hls from "hls.js";
import SubscriptionPlansModal from "@/components/SubscriptionPlansModal";



/* ─── TYPES ─── */
interface ContentItem {
  id: string;
  title: string;
  poster: string;
  backdrop: string;
  type: "movie" | "show";
  year?: string;
  duration?: string;
  imdbRating?: string;
  ageRating?: string;
  description?: string;
  language?: string;
  badge?: "NEW" | "TOP" | "HOT" | "TRENDING" | "EXCLUSIVE";
  genres?: string[];
  seasons?: number;
  contentType?: string;
  _id?: string;
  isPremium?: boolean;
  releaseDate?: string;
  trailerUrl?: string | null;
  hlsUrl?: string | null;
  videoUrl?: string | null;
  planRequired?: string;
}

type Tab = "home" | "movies" | "tvshows" | "new";

const PLAN_LEVEL: Record<string, number> = { free: 0, basic: 1, standard: 2, premium: 3 };

function isUserSubscribed(user: any): boolean {
  if (!user) return false;
  // Explicit false from profile means free / inactive
  if (user.subscription === false) return false;
  if (user.subscription === true) {
    const plan = String(user.subscriptionPlan || "standard").toLowerCase();
    if (plan && plan !== "free") {
      if (user.subscriptionExpiry) {
        const exp = new Date(user.subscriptionExpiry);
        if (!Number.isNaN(exp.getTime()) && exp.getTime() < Date.now()) return false;
      }
      return true;
    }
  }
  const status = String(user.subscriptionStatus || "").toLowerCase();
  const plan = String(user.subscriptionPlan || "free").toLowerCase();
  if (status !== "active") return false;
  if (!plan || plan === "free") return false;
  if (user.subscriptionExpiry) {
    const exp = new Date(user.subscriptionExpiry);
    if (!Number.isNaN(exp.getTime()) && exp.getTime() < Date.now()) return false;
  }
  return true;
}

function userPlanLevel(user: any): number {
  if (!isUserSubscribed(user)) return 0;
  const name = String(user.subscriptionPlan || "free").toLowerCase();
  if (name.includes("premium")) return 3;
  if (name.includes("standard")) return 2;
  if (name.includes("basic")) return 1;
  return PLAN_LEVEL[name] ?? 0;
}

function persistAppUser(partial: Record<string, any>) {
  try {
    const prev = JSON.parse(localStorage.getItem("appUser") || localStorage.getItem("user") || "{}");
    const next = { ...prev, ...partial };
    localStorage.setItem("appUser", JSON.stringify(next));
    localStorage.setItem("user", JSON.stringify(next));
    window.dispatchEvent(new Event("user-updated"));
    return next;
  } catch {
    return partial;
  }
}

function canPlayMovie(item: any, user: any): boolean {
  const planRequired = String(item?.planRequired || "free").toLowerCase().trim();
  const reqKey = planRequired.includes("vip")
    ? "vip"
    : planRequired.includes("premium")
    ? "premium"
    : planRequired.includes("standard")
    ? "standard"
    : planRequired.includes("basic")
    ? "basic"
    : "free";

  if (reqKey === "free") return true;
  if (!isUserSubscribed(user)) return false;

  const rawPlan = String(user?.subscriptionPlan || "free").toLowerCase();
  const userPlanKey = rawPlan.includes("vip")
    ? "vip"
    : rawPlan.includes("premium")
    ? "premium"
    : rawPlan.includes("standard")
    ? "standard"
    : rawPlan.includes("basic")
    ? "basic"
    : "free";

  const getLvl = (k: string) => {
    switch (k) {
      case "vip": return 4;
      case "premium": return 3;
      case "standard": return 2;
      case "basic": return 1;
      default: return 0;
    }
  };

  return getLvl(userPlanKey) >= getLvl(reqKey);
}

function resolveBannerVideo(item: any): { src: string; isTrailer: boolean; clipSeconds: number | null; embedSrc?: string } {
  const usable = (raw?: string | null) => {
    if (!raw || String(raw).startsWith("blob:")) return "";
    return getImageUrl(raw) || "";
  };
  const trailer = usable(item?.trailerUrl) || usable(item?.trailer) || usable(item?.trailer_url);
  if (trailer) {
    const youtubeId = trailer.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed\/|shorts\/|v\/|watch\?.*v=))([\w-]{11})/)?.[1];
    return {
      src: trailer,
      isTrailer: true,
      clipSeconds: null,
      embedSrc: youtubeId
        ? `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&mute=1&controls=0&loop=1&playlist=${youtubeId}&playsinline=1&rel=0`
        : undefined,
    };
  }
  const movie = usable(item?.hlsUrl) || usable(item?.videoUrl) || usable(item?.sourceVideoUrl);
  if (movie) return { src: movie, isTrailer: false, clipSeconds: 300 };
  return { src: "", isTrailer: false, clipSeconds: null };
}


/* ─── HELPERS ─── */
const getContinueWatching = () => {
  try {
    const data = JSON.parse(localStorage.getItem("continue_watching") || "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

const formatRelativeTime = (dateStr?: string) => {
  if (!dateStr) return "";
  const ts = new Date(dateStr).getTime();
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString();
};

/* ─── BADGES ─── */
function ImdbBadge({ rating }: { rating?: string }) {
  if (!rating) return null;
  return (
    <span className="flex items-center gap-1 bg-amber-400/15 border border-amber-400/40 text-amber-400 text-[11px] font-bold px-2 py-0.5 rounded">
      <Star className="w-2.5 h-2.5 fill-amber-400" />
      {rating}
    </span>
  );
}

function PremiumBadge() {
  return (
    <span className="flex items-center gap-1 bg-[#f5a623] text-black text-[9px] font-black px-2 py-[2px] rounded-sm uppercase tracking-wide">
      <Crown className="w-2.5 h-2.5" /> Premium
    </span>
  );
}

function FreeBadge() {
  return (
    <span className="flex items-center gap-1 bg-[#00c2a8] text-black text-[9px] font-black px-2 py-[2px] rounded-sm uppercase tracking-wide">
      Free
    </span>
  );
}

function ContentBadge({ badge }: { badge?: ContentItem["badge"] }) {
  if (!badge) return null;
  const map: Record<string, string> = {
    NEW: "bg-emerald-500 text-white",
    TOP: "bg-[#f5a623] text-black",
    HOT: "bg-orange-500 text-white",
    TRENDING: "bg-amber-400 text-white",
    EXCLUSIVE: "bg-purple-600 text-white",
  };
  return (
    <span className={`absolute top-2 left-2 z-10 px-1.5 py-[2px] text-[9px] font-black rounded-sm uppercase tracking-wider ${map[badge]}`}>
      {badge}
    </span>
  );
}

function AgeBadge({ rating }: { rating?: string }) {
  if (!rating) return null;
  return (
    <span className="px-1.5 py-[2px] text-[9px] font-black border border-white/10 text-white bg-black/40 backdrop-blur-md rounded">
      {rating}
    </span>
  );
}

/* ─── SECTION HEADER ─── */
function SectionHeader({ title, icon, onSeeAll, count }: { title: string; icon?: React.ReactNode; onSeeAll?: () => void; count?: number }) {
  return (
    <div className="flex items-center gap-3 mb-4 px-3 sm:px-6 lg:px-8">
      {icon && <div className="text-amber-400">{icon}</div>}
      <h2 className="text-white font-bold text-lg sm:text-xl tracking-tight">{title}</h2>
      {count !== undefined && count > 0 && (
        <span className="text-[10px] font-bold px-2 py-0.5 bg-zinc-800 border border-zinc-700 text-white/80 rounded-full">
          {count}
        </span>
      )}
      <div className="flex-1" />
      {onSeeAll && (
        <button onClick={onSeeAll} className="text-white/80 hover:text-white text-xs font-semibold transition-colors flex items-center gap-1 group">
          See all <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform text-amber-400" />
        </button>
      )}
    </div>
  );
}

/* ─── FEATURED CARD wrapper (delegates to LandscapeCard) ─── */
function FeaturedCard({ item, onPlay, size = "md" }: { item: ContentItem; onPlay: (item: ContentItem) => void; size?: "sm" | "md" | "lg" }) {
  return <LandscapeCard item={item} onClick={() => onPlay(item)} size={size} />;
}

/* ─── PORTRAIT CONTENT CARD wrapper (delegates to PortraitCard) ─── */
function ContentCard({ item, onPlay, size = "md", fullWidth = false }: { item: ContentItem; onPlay: (item: ContentItem) => void; size?: "sm" | "md" | "lg"; fullWidth?: boolean }) {
  return <PortraitCard item={item} onClick={() => onPlay(item)} size={size} fullWidth={fullWidth} />;
}

/* ─── HORIZONTAL ROWS ─── */
function useRowScroll() {
  const rowRef = useRef<HTMLDivElement>(null);
  const scroll = (dir: "left" | "right", amount = 800) => {
    if (!rowRef.current) return;
    rowRef.current.scrollBy({ left: dir === "left" ? -amount : amount, behavior: "smooth" });
  };
  return { rowRef, scroll };
}

function FeaturedRow({ title, icon, items, onPlay, size = "md", onSeeAll }: {
  title: string; icon?: React.ReactNode; items: ContentItem[]; onPlay: (item: ContentItem) => void; size?: "sm" | "md" | "lg"; onSeeAll?: () => void;
}) {
  const { rowRef, scroll } = useRowScroll();
  if (!items.length) return null;
  return (
    <div className="mb-6">
      <SectionHeader title={title} icon={icon} onSeeAll={onSeeAll} count={items.length} />
      <div className="relative group/row">
        <button onClick={() => scroll("left", 1200)} className="hidden lg:flex absolute left-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button onClick={() => scroll("right", 1200)} className="hidden lg:flex absolute right-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
          <ChevronRight className="w-4 h-4" />
        </button>
        <div ref={rowRef} className="flex gap-3 sm:gap-4 overflow-x-auto px-3 sm:px-6 lg:px-8 pb-2" style={{ scrollbarWidth: "none", msOverflowStyle: "none" } as React.CSSProperties}>
          {items.map((item) => (
            <FeaturedCard key={item.id || item._id} item={item} onPlay={onPlay} size={size} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ContentRow({ title, icon, items, onPlay, size = "md", onSeeAll }: {
  title: string; icon?: React.ReactNode; items: ContentItem[]; onPlay: (item: ContentItem) => void; size?: "sm" | "md" | "lg"; onSeeAll?: () => void;
}) {
  const { rowRef, scroll } = useRowScroll();
  if (!items.length) return null;
  return (
    <div className="mb-6">
      <SectionHeader title={title} icon={icon} onSeeAll={onSeeAll} count={items.length} />
      <div className="relative group/row">
        <button onClick={() => scroll("left", 900)} className="hidden lg:flex absolute left-2 top-[38%] -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button onClick={() => scroll("right", 900)} className="hidden lg:flex absolute right-2 top-[38%] -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
          <ChevronRight className="w-4 h-4" />
        </button>
        <div ref={rowRef} className="flex gap-4 overflow-x-auto px-3 sm:px-6 lg:px-8 pb-2" style={{ scrollbarWidth: "none", msOverflowStyle: "none" } as React.CSSProperties}>
          {items.map((item) => (
            <ContentCard key={item.id || item._id} item={item} onPlay={onPlay} size={size} />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ─── HERO BANNER ─── */
function Hero({ activeTab, onPlay, onSubscribeClick, isSubscribed }: { activeTab: Tab; onPlay: (item: ContentItem) => void; onSubscribeClick: () => void; isSubscribed?: boolean }) {
  const { data: homeData, isLoading } = useGetWebHome();
  
  const heroContent = useMemo(() => {
    const raw = homeData?.heroContent || [];
    if (activeTab === "movies") {
      return raw.filter((item: any) => item.type === "movie" || item.contentType === "movie");
    }
    // If no banners, fall back to trending/new movies so hero always plays something
    if (raw.length === 0) {
      return [...(homeData?.trendingNow || []), ...(homeData?.newReleases || []), ...(homeData?.topRated || [])]
        .filter((v, i, a) => a.findIndex((t) => (t.id || t._id) === (v.id || v._id)) === i)
        .slice(0, 8);
    }
    return raw;
  }, [homeData, activeTab]);

  const [current, setCurrent] = useState(0);
  const [fading, setFading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const [videoReady, setVideoReady] = useState(false);
  const [videoFallback, setVideoFallback] = useState<{ itemId: string; src: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);

  useEffect(() => {
    setCurrent(0);
  }, [activeTab, heroContent.length]);

  const go = useCallback((index: number) => {
    if (index === current) return;
    setFading(true);
    setVideoReady(false);
    setTimeout(() => { setCurrent(index); setFading(false); }, 350);
  }, [current]);

  const item = heroContent[current];
  const itemId = String(item?.id || item?._id || current);
  const baseBannerVideo = item ? resolveBannerVideo(item) : { src: "", isTrailer: false, clipSeconds: null as number | null };
  const hasFallback = videoFallback?.itemId === itemId;
  const bannerVideo = hasFallback
    ? { ...baseBannerVideo, src: videoFallback.src, isTrailer: false, clipSeconds: 300, embedSrc: undefined }
    : baseBannerVideo;

  // Load trailer or first-5-minutes movie clip
  useEffect(() => {
    const v = videoRef.current;
    if (bannerVideo.embedSrc) {
      setVideoReady(true);
      return;
    }
    if (!v || !bannerVideo.src) {
      setVideoReady(false);
      return;
    }

    let destroyed = false;
    const showVideo = () => {
      if (!destroyed) setVideoReady(true);
    };
    const showPoster = () => {
      if (!destroyed) setVideoReady(false);
    };
    const handleMediaError = () => {
      showPoster();
      if (!bannerVideo.isTrailer || !item) return;
      const fallback = [item.hlsUrl, item.videoUrl, item.sourceVideoUrl]
        .filter(Boolean)
        .map((source: string) => getImageUrl(source))
        .find((source: string) => source && source !== bannerVideo.src);
      if (fallback) setVideoFallback({ itemId, src: fallback });
    };
    v.addEventListener("playing", showVideo);
    v.addEventListener("waiting", showPoster);
    v.addEventListener("stalled", showPoster);
    v.addEventListener("error", handleMediaError);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    // Seek to 5 min into the video (for non-trailer previews so users see an exciting scene)
    const seekToMidpoint = () => {
      if (!bannerVideo.isTrailer && bannerVideo.clipSeconds && v.duration > 300) {
        v.currentTime = 300;
      }
    };

    const playSafe = () => {
      if (destroyed) return;
      seekToMidpoint();
      v.muted = muted;
      v.defaultMuted = muted;
      const prom = v.play();
      if (prom !== undefined) {
        prom.catch(() => {
          if (!v.muted) {
            v.muted = true;
            v.play().catch(() => {});
          }
        });
      }
    };

    const isM3u8 = bannerVideo.src.includes(".m3u8");
    if (isM3u8 && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, maxBufferLength: 30, lowLatencyMode: true });
      hlsRef.current = hls;
      hls.loadSource(bannerVideo.src);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (destroyed) return;
        playSafe();
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          showPoster();
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              hls.recoverMediaError();
              break;
            default:
              hls.destroy();
              break;
          }
        }
      });
    } else if (isM3u8 && v.canPlayType("application/vnd.apple.mpegurl")) {
      v.src = bannerVideo.src;
      const onReady = () => {
        if (destroyed) return;
        playSafe();
      };
      v.addEventListener("canplay", onReady, { once: true });
      v.addEventListener("loadeddata", onReady, { once: true });
      v.load();
    } else {
      v.src = bannerVideo.src;
      const onReady = () => {
        if (destroyed) return;
        playSafe();
      };
      v.addEventListener("canplay", onReady, { once: true });
      v.addEventListener("loadeddata", onReady, { once: true });
      if (v.readyState >= 2) {
        onReady();
      } else {
        v.load();
      }
    }

    return () => {
      destroyed = true;
      v.removeEventListener("playing", showVideo);
      v.removeEventListener("waiting", showPoster);
      v.removeEventListener("stalled", showPoster);
      v.removeEventListener("error", handleMediaError);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [bannerVideo.src, current, itemId]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  // Clip first 5 minutes when no trailer
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !bannerVideo.clipSeconds) return;
    const onTime = () => {
      if (v.currentTime >= (bannerVideo.clipSeconds || 300)) {
        go((current + 1) % Math.max(heroContent.length, 1));
      }
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [bannerVideo.clipSeconds, current, heroContent.length, go]);

  // Auto-advance carousel (always timed so banners cycle even during long trailers)
  useEffect(() => {
    if (heroContent.length <= 1 || isPaused) return;
    const ms = bannerVideo.src ? 10000 : 6000;
    const timer = setInterval(() => go((current + 1) % heroContent.length), ms);
    return () => clearInterval(timer);
  }, [current, heroContent.length, isPaused, bannerVideo.src, go]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center w-full bg-[#030306] aspect-[16/10] max-h-[280px] sm:aspect-auto sm:h-[min(70vh,820px)] sm:min-h-[380px] sm:max-h-none">
        <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
      </div>
    );
  }

  if (!item) {
    return null;
  }

  const planRequired = String(item?.planRequired || "free").toLowerCase().trim();
  const reqKey = planRequired.includes("vip")
    ? "vip"
    : planRequired.includes("premium")
    ? "premium"
    : planRequired.includes("standard")
    ? "standard"
    : planRequired.includes("basic")
    ? "basic"
    : "free";
  const isPaid = reqKey !== "free";
  const planBadgeName = reqKey === "vip" ? "VIP" : reqKey.charAt(0).toUpperCase() + reqKey.slice(1);
  const genres = [...new Set<string>(item.genres || [])];

  return (
    <div
      className="relative w-full overflow-hidden bg-[#030306] isolate
        min-h-[320px] h-[56vw] max-h-[420px]
        sm:min-h-[560px] sm:h-[min(72vh,820px)] sm:max-h-[820px]"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onTouchStart={() => setIsPaused(true)}
      onTouchEnd={() => setTimeout(() => setIsPaused(false), 2500)}
    >
      {/* Full-bleed media — edge to edge, no side gaps */}
      <div className={`absolute inset-0 transition-opacity duration-500 ${fading || videoReady ? "opacity-0" : "opacity-100"}`}>
        <img
          src={getImageUrl(item.backdrop || item.poster) || ""}
          alt={item.title}
          className="absolute inset-0 w-full h-full object-cover object-[center_30%] sm:object-center [filter:brightness(1.08)_contrast(1.04)_saturate(1.05)]"
          onError={(e) => {
            const target = e.target as HTMLImageElement;
            target.onerror = null;
            target.src = `https://images.unsplash.com/photo-1536440136628-849c177e76a1?w=1200&h=675&fit=crop&q=80`;
          }}
        />
      </div>

      <div className={`absolute inset-0 transition-opacity duration-700 ${fading ? "opacity-0" : videoReady ? "opacity-100" : "opacity-0"}`}>
        {bannerVideo.embedSrc ? (
          <iframe
            key={bannerVideo.embedSrc}
            src={bannerVideo.embedSrc}
            title={`${item.title || "Banner"} trailer`}
            className="absolute inset-0 h-full w-full border-0 pointer-events-none"
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <video
            ref={videoRef}
            className="absolute inset-0 w-full h-full object-cover object-[center_30%] sm:object-center [filter:brightness(1.06)_contrast(1.03)_saturate(1.04)]"
            playsInline
            muted
            autoPlay
            loop={bannerVideo.isTrailer}
            poster={getImageUrl(item.backdrop || item.poster) || undefined}
          />
        )}
      </div>

      {/* Left text readable + soft blend into page — keep image full width */}
      <div className="absolute inset-y-0 left-0 z-[1] pointer-events-none w-[70%] sm:w-[50%] bg-gradient-to-r from-[#030306]/88 via-[#030306]/40 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 z-[1] h-[34%] sm:h-[38%] pointer-events-none bg-gradient-to-t from-[#030306] via-[#030306]/50 to-transparent" />
      <div className="absolute top-0 left-0 right-0 z-[1] h-16 sm:h-28 pointer-events-none bg-gradient-to-b from-[#030306]/75 to-transparent" />

      {/* Mute */}
      {bannerVideo.src && (
        <button
          onClick={() => setMuted((m) => !m)}
          className="absolute top-[4.25rem] right-2.5 sm:top-28 sm:right-5 z-20 w-8 h-8 sm:w-11 sm:h-11 rounded-full bg-black/55 border border-white/20 text-white flex items-center justify-center active:bg-amber-400 active:text-black"
          aria-label={muted ? "Unmute" : "Mute"}
        >
          {muted ? <VolumeX className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <Volume2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
        </button>
      )}

      {/* Content — mobile: title + CTA only */}
      <div className="absolute inset-x-0 bottom-0 z-10 px-3 pb-12 pt-10 sm:px-10 sm:pb-28 sm:pt-32 lg:px-14">
        <div className={`max-w-2xl transition-all duration-500 ${fading ? "opacity-0 translate-y-3" : "opacity-100 translate-y-0"}`}>
          {/* Desktop badges only — keep mobile clean */}
          <div className="hidden sm:flex items-center gap-2 mb-3 flex-wrap">
            {isPaid && !isSubscribed ? (
              <span className="flex items-center gap-1 text-xs font-black px-2.5 py-1 rounded-md bg-amber-500 text-black">
                <Crown className="w-3 h-3 fill-black" /> {planBadgeName}
              </span>
            ) : null}
            <span className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full bg-amber-400/15 text-amber-300 border border-amber-400/30 backdrop-blur-sm">
              <Film className="w-3 h-3" />
              {bannerVideo.isTrailer ? "Trailer" : bannerVideo.src ? "Preview" : "Movie"}
            </span>
            {genres.slice(0, 2).map((g) => (
              <span key={g} className="text-white text-xs bg-black/45 backdrop-blur-sm border border-white/15 px-3 py-1.5 rounded-full font-semibold">{g}</span>
            ))}
          </div>

          <h1 className="text-lg sm:text-5xl lg:text-6xl font-black text-white leading-snug sm:leading-tight mb-1.5 sm:mb-4 tracking-tight drop-shadow-[0_2px_16px_rgba(0,0,0,0.75)] line-clamp-2 sm:line-clamp-none break-words pr-10 sm:pr-0">
            {item.title}
          </h1>

          <div className="hidden sm:flex items-center gap-3 mb-4 flex-wrap">
            <ImdbBadge rating={item.imdbRating} />
            <AgeBadge rating={item.ageRating} />
            {item.duration && <span className="text-white/90 text-xs font-semibold drop-shadow">{item.duration}</span>}
            {item.year && <span className="text-white/90 text-xs font-semibold drop-shadow">{item.year}</span>}
            {item.language && <span className="text-white/90 text-xs font-semibold drop-shadow">{item.language}</span>}
          </div>

          {/* Mobile: tiny meta row */}
          <div className="flex sm:hidden items-center gap-2 mb-2.5 text-[11px] text-white/85 font-semibold flex-wrap">
            {item.imdbRating && (
              <span className="flex items-center gap-0.5 text-amber-400">
                <Star className="w-3 h-3 fill-amber-400" /> {item.imdbRating}
              </span>
            )}
            {item.year && <span>{item.year}</span>}
            {genres[0] && <span className="text-white/65">· {genres[0]}</span>}
          </div>

          <p className="hidden sm:block text-white/95 text-sm sm:text-base leading-relaxed mb-7 max-w-xl line-clamp-3 drop-shadow-[0_1px_8px_rgba(0,0,0,0.8)]">
            {item.description}
          </p>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              onClick={() => onPlay(item)}
              className="flex items-center gap-1.5 sm:gap-2 min-h-[40px] px-5 py-2.5 sm:px-8 sm:py-3.5 bg-amber-400 hover:bg-amber-300 text-black font-bold rounded-full text-xs sm:text-sm tracking-wide transition-all active:scale-95 shadow-lg shadow-amber-900/40"
            >
              <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-black" />
              Watch Now
            </button>
            {isPaid && !isSubscribed && (
              <button
                onClick={onSubscribeClick}
                className="hidden sm:flex items-center gap-2 px-7 py-3.5 bg-black/40 hover:bg-black/55 text-white font-bold rounded-full text-sm tracking-wide transition-all active:scale-95 border border-white/30 backdrop-blur-md"
              >
                <Crown className="w-4 h-4 text-amber-400" /> Subscribe
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Dots */}
      {heroContent.length > 1 && (
        <div className="absolute bottom-5 sm:bottom-8 left-1/2 -translate-x-1/2 flex items-center gap-1.5 sm:gap-2 z-20">
          {heroContent.map((_, i) => (
            <button
              key={i}
              onClick={() => go(i)}
              aria-label={`Go to banner ${i + 1}`}
              className={`transition-all duration-300 rounded-full ${i === current ? "w-5 sm:w-8 h-[3px] sm:h-[5px] bg-amber-400" : "w-1.5 h-1.5 sm:w-2 sm:h-2 bg-white/50"}`}
            />
          ))}
        </div>
      )}

      {/* Prev / next — visible on mobile + desktop */}
      {heroContent.length > 1 && (
        <>
          <button
            onClick={() => go((current - 1 + heroContent.length) % heroContent.length)}
            className="absolute left-1.5 sm:left-3 top-1/2 -translate-y-1/2 w-8 h-8 sm:w-11 sm:h-11 flex items-center justify-center rounded-full bg-black/50 hover:bg-amber-400 hover:text-black text-white border border-white/20 hover:border-amber-400 transition-all z-20 shadow-lg"
            aria-label="Previous banner"
          >
            <ChevronLeft className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>
          <button
            onClick={() => go((current + 1) % heroContent.length)}
            className="absolute right-1.5 sm:right-3 top-1/2 -translate-y-1/2 w-8 h-8 sm:w-11 sm:h-11 flex items-center justify-center rounded-full bg-black/50 hover:bg-amber-400 hover:text-black text-white border border-white/20 hover:border-amber-400 transition-all z-20 shadow-lg"
            aria-label="Next banner"
          >
            <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>
        </>
      )}
    </div>
  );
}

/* ─── GENRE FILTER ─── */
function GenreFilter({ active, onChange }: { active: string; onChange: (g: string) => void }) {
  const { data: genresData } = useGetGenres({ limit: 50 });
  const genres: string[] = ["All", ...((genresData?.data || []).map((g: any) => g.name))];

  return (
    <div
      className="flex gap-2 overflow-x-auto overscroll-x-contain touch-pan-x px-3 sm:px-6 lg:px-8 pb-3 mb-5 sm:mb-6 -mx-0"
      style={{ scrollbarWidth: "none", WebkitOverflowScrolling: "touch" } as React.CSSProperties}
    >
      {genres.map((g) => (
        <button
          key={g}
          type="button"
          onClick={() => onChange(g)}
          className={`flex-shrink-0 min-h-[40px] px-4 sm:px-5 py-2 rounded-full text-sm font-semibold transition-all border whitespace-nowrap ${
            active === g
              ? "bg-amber-400 border-amber-400 text-black shadow-md shadow-amber-900/30"
              : "bg-transparent border-zinc-700 text-white/80 hover:border-zinc-500 hover:text-white active:bg-white/5"
          }`}
        >
          {g}
        </button>
      ))}
    </div>
  );
}

/* ─── SUBSCRIBE BANNER (Dynamic from API) ─── */
function SubscribeBanner({ onSubscribeClick }: { onSubscribeClick: () => void }) {
  const { settings } = useSettings();
  const { data: plansData } = useGetWebSubscriptionPlans();
  const plans = plansData?.data || [];
  const cheapest = plans.length > 0
    ? plans.reduce((a: any, b: any) => (a.price < b.price ? a : b), plans[0])
    : null;

  const formatCurrency = (val: number | string) => {
    const num = Number(val && typeof val === "string" ? val.replace(/[^0-9.-]+/g,"") : val) || 0;
    return settings?.currencyPosition === "before" 
      ? `${settings?.currencySymbol || '₹'}${num.toFixed(settings?.decimalPlaces ?? 2)}` 
      : `${num.toFixed(settings?.decimalPlaces ?? 2)} ${settings?.currencySymbol || '₹'}`;
  };

  return (
    <div className="mx-4 sm:mx-8 lg:mx-12 mb-10 rounded-2xl overflow-hidden relative">
      <div className="absolute inset-0" style={{ background: "linear-gradient(135deg, #0a1628 0%, #0f2044 50%, #091830 100%)" }} />
      <div className="absolute inset-0 bg-gradient-to-r from-[#0a1628]/95 via-[#0a1628]/70 to-transparent" />

      <div className="relative z-10 px-6 sm:px-10 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5">
        <div>
          <div className="flex items-center gap-2 mb-2">
            <div className="w-6 h-6 rounded-md bg-amber-400 flex items-center justify-center">
              <Crown className="w-3.5 h-3.5 text-white" />
            </div>
            <span className="text-amber-400 font-bold text-sm uppercase tracking-wider">Premium Plan</span>
          </div>
          <h3 className="text-white font-bold text-xl sm:text-2xl mb-1">Unlock All Premium Content</h3>
          <p className="text-white/80 text-sm">4K Ultra HD · No Ads · Download & Watch · Multi-Screen</p>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0">
          {cheapest && (
            <div className="text-right">
              {cheapest.originalPrice && cheapest.originalPrice > cheapest.price && (
                <p className="text-white text-xs line-through">{formatCurrency(cheapest.originalPrice)}</p>
              )}
              <p className="text-white font-bold text-xl">
                {formatCurrency(cheapest.price)}<span className="text-white/80 text-sm font-normal">/{cheapest.interval || "mo"}</span>
              </p>
            </div>
          )}
          <button
            onClick={onSubscribeClick}
            className="px-6 py-3 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl text-sm transition-all shadow-lg shadow-amber-900/40 whitespace-nowrap"
          >
            Subscribe Now
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── MOVIES GRID TAB ─── */
function MoviesTab({ onPlay }: { onPlay: (item: ContentItem) => void }) {
  const [activeGenre, setActiveGenre] = useState("All");
  const { data: browseData, isLoading } = useGetWebBrowse({ type: "movie", genre: activeGenre });
  const filtered = browseData?.items || [];

  return (
    <div className="pt-4 sm:pt-6 pb-24 sm:pb-20 w-full max-w-[100vw] overflow-x-hidden">
      <div className="px-3 sm:px-6 lg:px-12 mb-4 sm:mb-6">
        <h2 className="text-white font-bold text-xl sm:text-2xl tracking-tight">Movies</h2>
        <p className="text-white/60 text-sm mt-1">
          {isLoading ? "Loading..." : `${browseData?.pagination?.total || 0} movies available`}
        </p>
      </div>
      <GenreFilter active={activeGenre} onChange={setActiveGenre} />
      {isLoading ? (
        <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-amber-400" /></div>
      ) : filtered.length === 0 ? (
        <div className="px-3 sm:px-8 lg:px-12 text-center py-16">
          <Film className="w-10 h-10 text-white/30 mx-auto mb-3" />
          <p className="text-white/70 text-sm font-medium">No movies in this genre yet.</p>
        </div>
      ) : (
         <div className="px-3 sm:px-6 lg:px-8 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2 sm:gap-3 md:gap-4 pt-2">
           {filtered.map((item: any) => (
             <PortraitCard
               key={item.id || item._id}
               item={item}
               onClick={() => onPlay(item)}
               fullWidth
               hidePlayButton
             />
           ))}
         </div>
      )}
    </div>
  );
}

/* ─── NEW & HOT helpers ─── */
function parseContentDate(item: any): Date | null {
  // Never use `year` alone — `new Date(2025)` / `new Date("2025")` becomes Jan 1
  const candidates = [item.createdAt, item.addedAt, item.releaseDate, item.updatedAt];
  for (const raw of candidates) {
    if (!raw) continue;
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime()) && d.getFullYear() >= 2000) return d;
  }
  return null;
}

function formatFreshLabel(item: any): string {
  const d = parseContentDate(item);
  if (d) {
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days <= 0) return "Added today";
    if (days === 1) return "Added yesterday";
    if (days < 7) return `Added ${days} days ago`;
    if (days < 30) return `Added ${Math.floor(days / 7)} week${days >= 14 ? "s" : ""} ago`;
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }
  if (item.year) return String(item.year);
  return "New on Tataiya";
}

function contentBadgeLabel(item: any): string {
  if (item.badge) return String(item.badge);
  if (item.trending) return "TRENDING";
  if (item.isNewContent) return "NEW";
  return "HOT";
}

/* ─── NEW & HOT TAB ─── */
function NewHotTab({ onPlay, showToast }: { onPlay: (item: ContentItem) => void; showToast?: (msg: string) => void }) {
  const [, setLocation] = useLocation();
  const { data: homeData, isLoading } = useGetWebHome();
  const [filter, setFilter] = useState<"all" | "new" | "trending" | "hot">("all");
  const { data: wishlistData } = useGetWishlist({ limit: 200 });
  const toggleWishlistMutation = useToggleWishlist();
  const wishlistItems: any[] = wishlistData?.items || [];
  const wishlistIds = useMemo(
    () => new Set(wishlistItems.map((w: any) => String(w.id || w.contentId || ""))),
    [wishlistItems]
  );

  const allItems = useMemo(() => {
    if (!homeData) return [];
    const newReleases = homeData.newReleases || [];
    const trendingNow = homeData.trendingNow || [];
    const fallbackMovies = homeData.movies || homeData.allContent || homeData.sections?.flatMap((sec: any) => sec.content || []) || [];
    return [...newReleases, ...trendingNow, ...fallbackMovies]
      .filter((v, i, a) => a.findIndex((t) => (t.id || t._id) === (v.id || v._id)) === i)
      .sort((a, b) => {
        const dateA = parseContentDate(a)?.getTime() || 0;
        const dateB = parseContentDate(b)?.getTime() || 0;
        return dateB - dateA;
      })
      .slice(0, 30);
  }, [homeData]);

  const filtered = useMemo(() => {
    if (filter === "all") return allItems;
    if (filter === "new") {
      return allItems.filter((i: any) => i.isNewContent || i.badge === "NEW" || /new/i.test(String(i.badge || "")));
    }
    if (filter === "trending") {
      return allItems.filter((i: any) => i.trending || i.badge === "TRENDING" || /trend/i.test(String(i.badge || "")));
    }
    return allItems.filter((i: any) => i.badge === "HOT" || (!i.trending && !i.isNewContent));
  }, [allItems, filter]);

  const featured = filtered[0];
  const rest = filtered.slice(1);

  const handleWatchlist = (e: React.MouseEvent, item: any) => {
    e.stopPropagation();
    const token = localStorage.getItem("appAccessToken") || localStorage.getItem("accessToken");
    if (!token) {
      showToast?.("Sign in to save movies to your list");
      setLocation("/login");
      return;
    }
    const id = String(item.id || item._id || "");
    toggleWishlistMutation.mutate(
      { contentId: id, contentType: "movie" },
      {
        onSuccess: () => {
          const wasIn = wishlistIds.has(id);
          showToast?.(wasIn ? `Removed "${item.title}" from My List` : `Saved "${item.title}" to My List`);
        },
        onError: () => showToast?.("Could not update My List"),
      }
    );
  };

  if (isLoading || !homeData) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
      </div>
    );
  }

  const filters = [
    { key: "all" as const, label: "All", icon: <Flame className="w-3.5 h-3.5" /> },
    { key: "new" as const, label: "Just In", icon: <Sparkles className="w-3.5 h-3.5" /> },
    { key: "trending" as const, label: "Trending", icon: <TrendingUp className="w-3.5 h-3.5" /> },
    { key: "hot" as const, label: "Popular", icon: <Star className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="relative pb-24">
      {/* Atmosphere */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[420px] opacity-90"
        style={{
          background:
            "radial-gradient(ellipse 80% 60% at 50% -10%, rgba(255,184,0,0.18), transparent 55%), linear-gradient(180deg, #12100a 0%, #030306 70%)",
        }}
      />

      <div className="relative max-w-6xl mx-auto px-3 sm:px-6 lg:px-8 pt-6 sm:pt-8">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-8">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-amber-400/10 border border-amber-400/25 text-amber-400 text-[10px] font-bold uppercase tracking-[0.18em] mb-3">
              <Flame className="w-3 h-3" /> Fresh on Tataiya
            </div>
            <h2 className="text-white font-black text-3xl sm:text-4xl tracking-tight">New & Hot</h2>
            <p className="text-white/55 text-sm mt-2 max-w-md">
              Latest drops, trending titles, and what everyone is watching now.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-bold transition-all ${
                  filter === f.key
                    ? "bg-amber-400 text-black shadow-[0_8px_24px_rgba(255,184,0,0.35)]"
                    : "bg-white/5 text-white/70 border border-white/10 hover:bg-white/10 hover:text-white"
                }`}
              >
                {f.icon}
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="text-center py-20 rounded-3xl border border-white/10 bg-white/[0.03]">
            <Flame className="w-10 h-10 text-amber-400/50 mx-auto mb-3" />
            <p className="text-white/70 text-sm font-medium">Nothing in this lane yet.</p>
            <p className="text-white/40 text-xs mt-1">Try another filter or check back soon.</p>
          </div>
        ) : (
          <div className="space-y-8">
            {/* Featured spotlight */}
            {featured && (
              <article
                onClick={() => onPlay(featured)}
                className="group relative overflow-hidden rounded-3xl border border-amber-400/20 bg-[#0c0c10] cursor-pointer shadow-[0_24px_80px_-40px_rgba(255,184,0,0.45)]"
              >
                <div className="grid md:grid-cols-[1.15fr_1fr] min-h-[280px]">
                  <div className="relative aspect-[16/10] md:aspect-auto md:min-h-[320px]">
                    <img
                      src={getImageUrl(featured.backdrop || featured.poster)}
                      alt={featured.title}
                      className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-r from-transparent via-[#0c0c10]/20 to-[#0c0c10] hidden md:block" />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#0c0c10] via-transparent to-black/20 md:hidden" />
                    <span className="absolute left-4 top-4 px-2.5 py-1 rounded-md bg-amber-400 text-black text-[10px] font-black uppercase tracking-wider">
                      {contentBadgeLabel(featured)}
                    </span>
                  </div>
                  <div className="relative flex flex-col justify-center p-5 sm:p-8 gap-4">
                    <p className="text-amber-400/90 text-[11px] font-bold uppercase tracking-[0.16em]">
                      {formatFreshLabel(featured)}
                    </p>
                    <h3 className="text-white text-2xl sm:text-3xl font-black leading-tight tracking-tight">
                      {featured.title}
                    </h3>
                    {featured.description && (
                      <p className="text-white/55 text-sm leading-relaxed line-clamp-3">{featured.description}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {(featured.genres || []).slice(0, 3).map((g: string) => (
                        <span key={g} className="text-[10px] font-bold px-2.5 py-1 rounded-full border border-white/10 text-white/70 uppercase tracking-wider">
                          {g}
                        </span>
                      ))}
                      {featured.ageRating && (
                        <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-white/5 text-white/50 uppercase">
                          {featured.ageRating}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onPlay(featured); }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 text-black text-sm font-bold hover:bg-amber-300 transition-colors"
                      >
                        <Play className="w-4 h-4 fill-black" /> Watch Now
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleWatchlist(e, featured)}
                        className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-bold transition-colors ${
                          wishlistIds.has(String(featured.id || featured._id || ""))
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                            : "border-white/15 bg-white/5 text-white hover:bg-white/10"
                        }`}
                      >
                        {wishlistIds.has(String(featured.id || featured._id || "")) ? (
                          <><Check className="w-4 h-4" /> In My List</>
                        ) : (
                          <><Plus className="w-4 h-4" /> My List</>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            )}

            {/* Grid */}
            {rest.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h4 className="text-white font-bold text-lg tracking-tight">More to watch</h4>
                  <span className="text-white/40 text-xs font-medium">{filtered.length} titles</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1 sm:gap-2">
                  {rest.map((item: any) => {
                    const id = String(item.id || item._id || "");
                    const inList = wishlistIds.has(id);
                    return (
                      <article
                        key={id}
                        onClick={() => onPlay(item)}
                        className="group rounded-2xl overflow-hidden bg-[#0e0e14] border border-white/8 hover:border-amber-400/30 transition-all cursor-pointer hover:shadow-[0_16px_48px_-24px_rgba(255,184,0,0.4)]"
                      >
                        <div className="relative aspect-[16/9] bg-black overflow-hidden">
                          <img
                            src={getImageUrl(item.backdrop || item.poster)}
                            alt={item.title}
                            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/10" />
                          <span className="absolute left-3 top-3 px-2 py-0.5 rounded bg-black/70 border border-white/10 text-[9px] font-black uppercase tracking-wider text-amber-400">
                            {contentBadgeLabel(item)}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onPlay(item); }}
                            className="absolute right-3 bottom-3 w-10 h-10 rounded-full bg-amber-400 text-black flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity shadow-lg"
                            aria-label="Watch"
                          >
                            <Play className="w-4 h-4 fill-black ml-0.5" />
                          </button>
                        </div>
                        <div className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-white font-bold text-[15px] leading-snug line-clamp-2">{item.title}</h3>
                          </div>
                          <p className="text-amber-400/80 text-[11px] font-semibold">{formatFreshLabel(item)}</p>
                          {item.description && (
                            <p className="text-white/45 text-xs leading-relaxed line-clamp-2">{item.description}</p>
                          )}
                          <div className="flex items-center gap-2 flex-wrap pt-0.5">
                            {(item.genres || []).slice(0, 2).map((g: string) => (
                              <span key={g} className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-white/5 text-white/55 uppercase tracking-wider">
                                {g}
                              </span>
                            ))}
                          </div>
                          <div className="flex gap-2 pt-1">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onPlay(item); }}
                              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-amber-400 text-black text-xs font-bold hover:bg-amber-300 transition-colors"
                            >
                              <Play className="w-3.5 h-3.5 fill-black" /> Watch
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleWatchlist(e, item)}
                              className={`inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${
                                inList
                                  ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10"
                                  : "border-white/12 text-white/80 hover:bg-white/5"
                              }`}
                              aria-label={inList ? "In My List" : "Add to My List"}
                            >
                              {inList ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                              <span className="hidden xs:inline">{inList ? "Saved" : "My List"}</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function getSectionItems(section: any, movies: any[], homeData: any) {
  if (section.content && section.content.length > 0) return section.content;
  if (section.category && homeData && homeData[section.category] && homeData[section.category].length > 0) return homeData[section.category];
  
  let sourceItems = movies;
  if (section.contentType === 'movie') {
    sourceItems = sourceItems.filter(i => i.contentType !== 'show' && i.contentType !== 'tvShow' && i._webKind !== 'show');
  } else if (section.contentType === 'web' || section.contentType === 'tvShow' || section.contentType === 'show') {
    sourceItems = sourceItems.filter(i => i.contentType === 'show' || i.contentType === 'tvShow' || i._webKind === 'show');
  }
  
  let filteredItems = [...sourceItems];
  if (section.contentSelection === 'dynamic' || section.contentSelection === 'mixed') {
    if (section.filterKey && section.filterKey !== 'none') {
       const fKey = section.filterKey;
       const fVal = section.filter?.[fKey] || section.filterValue; // Fallback to raw filterValue if filter obj is missing
       if (fKey === 'genres') {
          filteredItems = filteredItems.filter(i => i.genres?.includes(fVal));
       } else if (fKey === 'isNewContent' || fKey === 'trending' || fKey === 'featured') {
          filteredItems = filteredItems.filter(i => i[fKey] === (fVal === 'true' || fVal === true));
       } else {
          filteredItems = filteredItems.filter(i => i[fKey] === fVal);
       }
    }
  }

  if (section.contentSelection === 'manual') {
    filteredItems = sourceItems.filter(item => {
      const itId = String(item._id || item.id);
      return section.manualContentIds?.some((mid: any) => String(mid) === itId);
    });
  } else if (section.contentSelection === 'mixed') {
    const manualItems = sourceItems.filter(item => {
      const itId = String(item._id || item.id);
      return section.manualContentIds?.some((mid: any) => String(mid) === itId);
    });
    const manualIds = new Set(manualItems.map(i => String(i._id || i.id)));
    filteredItems = [...manualItems, ...filteredItems.filter(i => !manualIds.has(String(i._id || i.id)))];
  }

  if (section.sortBy) {
    const sKey = Object.keys(section.sortBy)[0] || section.sortKey;
    const sDir = section.sortBy[sKey] || section.sortDir || -1;
    filteredItems = [...filteredItems].sort((a, b) => {
       if (a[sKey] < b[sKey]) return -1 * sDir;
       if (a[sKey] > b[sKey]) return 1 * sDir;
       return 0;
    });
  }

  // Deduplicate items by ID
  const seenIds = new Set<string>();
  filteredItems = filteredItems.filter((it: any) => {
    const itId = String(it._id || it.id);
    if (!itId || seenIds.has(itId)) return false;
    seenIds.add(itId);
    return true;
  });

  if (section.limit) {
    filteredItems = filteredItems.slice(0, section.limit);
  }

  return filteredItems;
}

/* ─── HOME TAB ─── */
function HomeTab({ onPlay, onSubscribeClick, isSubscribed, user, onSignIn }: {
  onPlay: (item: ContentItem) => void;
  onSubscribeClick: () => void;
  isSubscribed?: boolean;
  user?: any;
  onSignIn?: () => void;
}) {
  const [, setLocation] = useLocation();
  const { settings } = useSettings();
  const showMovieSection = settings.moduleMovies !== false;
  const cwScrollRef = useRef<HTMLDivElement>(null);
  const { data: homeData, isLoading: isHomeLoading } = useGetWebHome();
  const { data: watchHistoryData } = useGetWatchHistory({ limit: 10 });
  const { data: sectionsData, isLoading: isSectionsLoading } = useGetSections({ platform: 'web', activeOnly: true });
  const { data: allContentRes, isLoading: isAllContentLoading } = useGetWebAllContent();
  
  const cw = watchHistoryData?.items || [];
  const webSections = (sectionsData?.data || []).sort((a: any, b: any) => (a.position || 0) - (b.position || 0));
  const movies = allContentRes?.movies || [];
  const tvShowsList: any[] = allContentRes?.tvShows || [];

  if (isHomeLoading || isSectionsLoading || isAllContentLoading || !homeData) return <div className="flex justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-amber-400" /></div>;

  return (
    <div className="pb-20 space-y-6 pt-6 sm:pt-8 relative z-10 bg-[#030306]">
      {cw.length > 0 && (
        <section className="px-3 sm:px-6 lg:px-8">
          <SectionHeader title="Continue Watching" icon={<Clock className="w-4 h-4" />} />
          <div className="relative group/row">
            <button onClick={() => cwScrollRef.current?.scrollBy({ left: -1200, behavior: 'smooth' })} className="hidden lg:flex absolute left-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button onClick={() => cwScrollRef.current?.scrollBy({ left: 1200, behavior: 'smooth' })} className="hidden lg:flex absolute right-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-black/80 border border-zinc-700/60 text-white opacity-0 group-hover/row:opacity-100 hover:bg-amber-400 hover:border-amber-400 transition-all shadow-xl">
              <ChevronRight className="w-4 h-4" />
            </button>
            <div ref={cwScrollRef} className="flex gap-3 overflow-x-auto pb-3" style={{ scrollbarWidth: "none", msOverflowStyle: "none" } as React.CSSProperties}>
              {cw.map((item: any) => (
                <div
                  key={item.id}
                  className="group relative flex-shrink-0 w-[220px] sm:w-[260px] md:w-[280px] cursor-pointer"
                  onClick={() => onPlay(item)}
                >
                  <div className="relative rounded-xl overflow-hidden bg-zinc-900 shadow-lg" style={{ aspectRatio: "16/9" }}>
                    <img
                      src={getImageUrl(item.backdrop || item.thumbnail || item.poster || item.posterImage) || ""}
                      alt={item.title || ""}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      onError={(e) => { (e.target as HTMLImageElement).style.backgroundColor = "#111"; }}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />
                    {item.imdbRating && (
                      <div className="absolute top-1.5 left-1.5 z-10">
                        <ImdbBadge rating={item.imdbRating} />
                      </div>
                    )}
                    <div className="absolute bottom-0 left-0 right-0 px-2 pb-2 pt-6">
                      <p className="text-white font-bold text-[11px] truncate leading-tight">
                        {item.showTitle || item.title}
                      </p>
                      {item.showTitle && (
                        <p className="text-white/80 text-[10px] truncate mt-0.5">
                          {item.title}
                        </p>
                      )}
                    </div>
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-zinc-700/60">
                      <div className="h-full bg-amber-400 rounded-r-full transition-all" style={{ width: `${Math.min(100, Math.round(item.progressPercent || 0))}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {webSections.length > 0 ? (
        webSections
          .filter((section: any) => {
            if (!showMovieSection) {
              if (section.contentType === 'movie' || section.type === 'movie') return false;
            }
            return true;
          })
          .map((section: any, index: number) => {
          if (section.layout === 'ad') {
            return (
              <Fragment key={section._id || index}>
                {section.itemType === 'google-adsense' ? <GoogleAdsenseBanner /> : <HomeBannerAd adId={section.manualContentIds?.[0]} />}
              </Fragment>
            );
          }

          let rowContent = null;
          const combinedContent = [...movies, ...tvShowsList];
          const items = getSectionItems(section, combinedContent, homeData);
          
          if (items.length === 0) return null;

          if (section.layout === 'grid') {
            const isLandscape = section.itemType === 'landscape';
            const isDrama = section.itemType === 'drama';
            const onSeeAll = section.showViewAll === false
              ? undefined
              : () => setLocation(`/browse?section=${encodeURIComponent(section._id || section.id || section.key)}`);
            rowContent = (
              <div className="mb-6">
                <SectionHeader title={section.title} onSeeAll={onSeeAll} count={items.length} />
                <div className={`px-3 sm:px-6 lg:px-8 grid ${isLandscape ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3' : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 sm:gap-3.5'} pt-2`}>
                  {items.map((item: any) => (
                    <Fragment key={item.id || item._id}>
                      {isLandscape ? (
                        <LandscapeCard item={item} onClick={() => onPlay(item)} fullWidth />
                      ) : (
                        <PortraitCard item={item} onClick={() => onPlay(item)} fullWidth hidePlayButton aspectRatio={isDrama ? "9/16" : "2/3"} />
                      )}
                    </Fragment>
                  ))}
                </div>
              </div>
            );
          } else {
            const isPortrait = section.itemType === 'portrait' || section.itemType === 'drama' || section.itemType === 'poster';
            const onSeeAll = section.showViewAll === false
              ? undefined
              : () => setLocation(`/browse?section=${encodeURIComponent(section._id || section.id || section.key)}`);
            if (isPortrait) {
              rowContent = <ContentRow title={section.title} items={items} onPlay={onPlay} onSeeAll={onSeeAll} />;
            } else {
              rowContent = <FeaturedRow title={section.title} items={items} onPlay={onPlay} onSeeAll={onSeeAll} />;
            }
          }
          
          return (
            <Fragment key={section._id || index}>
              {rowContent}
            </Fragment>
          );
        })
      ) : (
        <>
          {/* HARDCODED FALLBACK START */}
          {homeData.trendingNow?.length > 0 && (
            <FeaturedRow title="Trending Now" icon={<TrendingUp className="w-4 h-4" />} items={homeData.trendingNow} onPlay={onPlay} onSeeAll={() => setLocation("/browse?trending")} />
          )}

          {/* ── HOME PAGE AD BANNER ── */}
          <HomeBannerAd />

          {homeData.newReleases?.length > 0 && (
            <FeaturedRow title="New Releases" icon={<Sparkles className="w-4 h-4" />} items={homeData.newReleases} onPlay={onPlay} onSeeAll={() => setLocation("/browse?new")} />
          )}

          {/* ── GOOGLE ADSENSE BANNER ── */}
          <GoogleAdsenseBanner />

          {!isSubscribed && <SubscribeBanner onSubscribeClick={onSubscribeClick} />}

          {showMovieSection && homeData.topRated?.length > 0 && (
            <FeaturedRow title="Top Rated Movies" icon={<Star className="w-4 h-4" />} items={homeData.topRated} onPlay={onPlay} size="lg" onSeeAll={() => setLocation("/browse?top-rated")} />
          )}

          {/* ── SECOND AD BANNER (mid-content) ── */}
          <HomeBannerAd />

          {showMovieSection && homeData.actionMovies?.length > 0 && (
            <FeaturedRow title="Action & Adventure" icon={<Flame className="w-4 h-4" />} items={homeData.actionMovies} onPlay={onPlay} onSeeAll={() => setLocation("/browse?action")} />
          )}
          
          {/* ── SECOND GOOGLE ADSENSE BANNER ── */}
          <GoogleAdsenseBanner />

          {/* ── THIRD AD BANNER (bottom) ── */}
          <HomeBannerAd />
          {/* HARDCODED FALLBACK END */}
        </>
      )}

      {/* Subscribe Banner if there are dynamic sections, to ensure it always renders at bottom if not shown in hardcoded fallback */}
      {webSections.length > 0 && !isSubscribed && <SubscribeBanner onSubscribeClick={onSubscribeClick} />}

      <div className="px-3 sm:px-6 lg:px-8 pb-4 pt-2">
        <WebsiteReviews
          user={user}
          onSignInRequired={() => (onSignIn ? onSignIn() : setLocation("/login"))}
          variant="full"
        />
      </div>
    </div>
  );
}

/* ─── USER DROPDOWN ─── */
function UserDropdown({ onSignIn, onSignOut, user }: { onSignIn: () => void; onSignOut?: () => void; user?: any }) {
  const [, setLocation] = useLocation();
  const isSubscribed = isUserSubscribed(user);
  const rawPlan = String(user?.subscriptionPlan || "").trim().toLowerCase();
  const planLabel = !user
    ? "Sign in for full access"
    : isSubscribed
    ? `${rawPlan ? rawPlan.charAt(0).toUpperCase() + rawPlan.slice(1) : "Basic"} Plan`
    : "Free Plan";

  return (
    <div className="absolute top-[calc(100%+8px)] right-0 w-[260px] bg-[#0a0a10] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-200">
      <div className="p-4 flex items-center gap-3 border-b border-zinc-800">
        {user && user.avatar ? (
          <img
            src={getImageUrl(user.avatar)}
            alt={user.name || "User"}
            className="w-10 h-10 rounded-full object-cover flex-shrink-0"
          />
        ) : (
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-amber-500 to-amber-800 flex items-center justify-center flex-shrink-0 uppercase font-bold text-sm text-black">
            {user ? user.name?.[0] || "U" : <User className="w-4 h-4 text-white" />}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="text-white font-bold text-sm truncate leading-none">{user ? user.name || "User" : "Guest User"}</p>
            {user && isSubscribed && <Crown className="w-3.5 h-3.5 text-amber-500 fill-amber-500 flex-shrink-0" />}
          </div>
          <p className="text-white text-[11px] truncate mt-1 leading-none font-medium">
            {planLabel}
          </p>
        </div>
      </div>

      <div className="p-1.5 space-y-0.5">
        {[
          { label: "Account Settings", href: "/account", icon: <User className="w-4 h-4" /> },
          { label: "My Watchlist", href: "/wishlist", icon: <Bookmark className="w-4 h-4" /> },
          { label: "Help & Support", href: "/help-support", icon: <AlertCircle className="w-4 h-4" /> },
        ].map((opt) => (
          <button
            key={opt.label}
            onClick={() => setLocation(opt.href)}
            className="w-full flex items-center gap-3 px-3 py-2 text-white/80 hover:text-white hover:bg-white/5 rounded-xl text-left text-xs font-semibold transition-all"
          >
            {opt.icon}
            {opt.label}
          </button>
        ))}
      </div>

      <div className="p-3 border-t border-zinc-800 bg-zinc-950/50">
        {user ? (
          <button
            onClick={onSignOut}
            className="w-full py-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-white hover:text-white font-bold rounded-xl text-xs transition-all text-center"
          >
            Sign Out
          </button>
        ) : (
          <button
            onClick={onSignIn}
            className="w-full py-2 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl text-xs transition-all text-center shadow-md shadow-amber-900/20"
          >
            Log In / Register
          </button>
        )}
      </div>
    </div>
  );
}

/* ─── SIGN IN MODAL ─── */
function SignInModal({ onClose }: { onClose: () => void }) {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [usePhone, setUsePhone] = useState(false);
  const [otp, setOtp] = useState("");
  const [verificationId, setVerificationId] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const { settings } = useSettings();
  const { resolvedTheme } = useTheme();
  const otpEnabled = true; // Always show Phone OTP; Message Central used when configured in admin
  const otpLen = Number(settings.messageCentralOtpLength || 4);
  const countryCode = String(settings.messageCentralCountryCode || "91");

  const getLogoUrl = () => {
    if (resolvedTheme === "dark" && settings.darkLogoUrl) return getImageUrl(settings.darkLogoUrl);
    if (resolvedTheme === "light" && settings.lightLogoUrl) return getImageUrl(settings.lightLogoUrl);
    if (settings.logoUrl) return getImageUrl(settings.logoUrl);
    return "/logo.png";
  };
  const logoUrl = getLogoUrl();

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  useEffect(() => {
    if (isLogin) setUsePhone(true);
  }, [isLogin]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  const persistSession = (res: any, fallbackName?: string) => {
    localStorage.setItem("appAccessToken", res.accessToken);
    localStorage.setItem("accessToken", res.accessToken);
    const loggedIn = {
      id: res.userId,
      name: res.name || fallbackName || "User",
      avatar: res.avatar || null,
      email: res.email || null,
      phone: res.phone || null,
      subscriptionPlan: res.subscriptionPlan || "free",
      subscriptionStatus: res.subscriptionStatus || "inactive",
      subscriptionExpiry: res.subscriptionExpiry || null,
      subscription: !!res.subscription || (res.subscriptionStatus === "active" && res.subscriptionPlan && res.subscriptionPlan !== "free"),
    };
    localStorage.setItem("appUser", JSON.stringify(loggedIn));
    localStorage.setItem("user", JSON.stringify(loggedIn));
    window.location.reload();
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (isLogin) {
        const res = await loginClient({ email, password });
        persistSession(res, email.split("@")[0]);
      } else {
        const res = await registerClient({ email, password, name, phone: phone.replace(/\D/g, "").slice(-10) || undefined });
        persistSession(res, name);
      }
    } catch (err: any) {
      setError(err.message || "An error occurred");
    } finally {
      setLoading(false);
    }
  };

  const handleSendOtp = async () => {
    setError("");
    const mobileNumber = phone.replace(/\D/g, "").slice(-10);
    if (!/^\d{10}$/.test(mobileNumber)) {
      setError("Enter a valid 10-digit mobile number");
      return;
    }
    setLoading(true);
    try {
      const res = await sendOtpClient(mobileNumber);
      if (!res?.success) throw new Error(res?.message || "Failed to send OTP");
      setVerificationId(res.verificationId || "");
      setOtpSent(true);
      setResendIn(45);
      setOtp("");
    } catch (err: any) {
      setError(err.message || "Failed to send OTP");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const mobileNumber = phone.replace(/\D/g, "").slice(-10);
    if (!/^\d{10}$/.test(mobileNumber)) {
      setError("Enter a valid 10-digit mobile number");
      return;
    }
    if (otp.trim().length < 4) {
      setError(`Enter the ${otpLen}-digit OTP`);
      return;
    }
    setLoading(true);
    try {
      const res = await verifyOtpClient({
        mobileNumber,
        otp: otp.trim(),
        verificationId: verificationId || undefined,
        deviceId: "web",
        deviceName: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 80) : "web",
      });
      if (!res?.success || !res?.accessToken) throw new Error(res?.message || "OTP verification failed");
      persistSession(res, mobileNumber);
    } catch (err: any) {
      setError(err.message || "OTP verification failed");
    } finally {
      setLoading(false);
    }
  };

  const phoneOtpMode = isLogin && usePhone && otpEnabled;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-md" onClick={onClose} />

      <div className="relative z-10 w-full max-w-[520px] bg-[#0c0c14] border border-zinc-800 rounded-2xl overflow-hidden shadow-2xl flex max-h-[92vh]">
        <div className="hidden sm:flex w-[180px] flex-shrink-0 relative overflow-hidden bg-black flex-col justify-between p-6">
          <div className="absolute inset-0 bg-gradient-to-br from-amber-500/30 via-black/90 to-[#030306]/95 z-0" />
          <div className="relative z-10 flex flex-col items-center justify-center h-full gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={settings.platformName || "StreamIT"} className="h-16 w-auto object-contain drop-shadow-2xl" />
            ) : (
              <>
                <div className="w-12 h-12 rounded-2xl bg-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/50">
                  <Play className="w-6 h-6 text-white fill-white ml-0.5" />
                </div>
                <span className="text-white font-bold text-[15px] tracking-tight mt-2">{settings.platformName || "StreamIT"}</span>
              </>
            )}
            <p className="text-[10px] text-white/80 text-center font-medium mt-3 leading-relaxed">Your portal to premium cinematic experiences.</p>
          </div>
        </div>

        <div className="flex-1 flex flex-col p-8 overflow-y-auto">
          <button onClick={onClose} className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-full text-white hover:text-white hover:bg-white/5 transition-all z-10">
            <X className="w-4 h-4" />
          </button>

          <h2 className="text-white font-bold text-xl sm:text-2xl tracking-tight mb-1 pr-6">{isLogin ? "Welcome Back" : "Create Account"}</h2>
          <p className="text-white text-xs sm:text-sm mb-6 font-medium">
            {isLogin ? "New to the platform? " : "Already have an account? "}
            <button
              onClick={() => {
                setIsLogin(!isLogin);
                setError("");
                setOtpSent(false);
                setUsePhone(false);
              }}
              className="text-amber-400 hover:underline font-bold transition-all"
            >
              {isLogin ? "Sign Up Free" : "Log In"}
            </button>
          </p>

          {error && <div className="mb-4 p-3.5 bg-amber-400/10 border border-amber-400/20 rounded-xl text-amber-400 text-xs font-semibold leading-snug">{error}</div>}

          {/* Phone OTP / Email toggle for login */}
          {isLogin && (
            <div className="flex gap-1 mb-3 bg-zinc-900/60 rounded-xl p-1">
              <button
                type="button"
                onClick={() => { setUsePhone(true); setError(""); setOtpSent(false); }}
                className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all ${usePhone ? "bg-amber-400 text-black" : "text-white hover:text-white"}`}
              >Phone OTP</button>
              <button
                type="button"
                onClick={() => { setUsePhone(false); setError(""); setOtpSent(false); }}
                className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-all ${!usePhone ? "bg-amber-400 text-black" : "text-white hover:text-white"}`}
              >Email</button>
            </div>
          )}

          {phoneOtpMode ? (
            <form onSubmit={handleVerifyOtp} className="flex flex-col gap-3.5">
              <div className="flex gap-2">
                <div className="w-14 shrink-0 flex items-center justify-center rounded-xl bg-zinc-900 border border-zinc-800 text-white/70 text-[11px] font-bold">
                  +{countryCode}
                </div>
                <input
                  type="tel"
                  inputMode="numeric"
                  required
                  maxLength={10}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="10-digit mobile"
                  disabled={otpSent}
                  className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all"
                />
              </div>
              {otpSent && (
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={8}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  placeholder={`${otpLen}-digit OTP`}
                  className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all"
                />
              )}
              {!otpSent ? (
                <button
                  type="button"
                  disabled={loading || phone.length !== 10}
                  onClick={handleSendOtp}
                  className="w-full mt-2 py-3 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl transition-all text-xs flex justify-center items-center h-[44px] disabled:opacity-50"
                >
                  {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Send OTP"}
                </button>
              ) : (
                <>
                  <button
                    type="submit"
                    disabled={loading || otp.length < 4}
                    className="w-full mt-2 py-3 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl transition-all text-xs flex justify-center items-center h-[44px] disabled:opacity-50"
                  >
                    {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify & Continue"}
                  </button>
                  <button
                    type="button"
                    disabled={loading || resendIn > 0}
                    onClick={handleSendOtp}
                    className="text-[11px] text-white/60 hover:text-white font-semibold disabled:opacity-40"
                  >
                    {resendIn > 0 ? `Resend OTP in ${resendIn}s` : "Resend OTP"}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setOtpSent(false); setOtp(""); setVerificationId(""); setError(""); }}
                    className="text-[11px] text-white/50 hover:text-white font-medium"
                  >
                    Change number
                  </button>
                </>
              )}
            </form>
          ) : (
            <form onSubmit={handleEmailSubmit} className="flex flex-col gap-3.5">
              {!isLogin && (
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full Name"
                  className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all"
                />
              )}

              <input
                type={isLogin ? "text" : "email"}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email Address"
                className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all"
              />

              {!isLogin && (
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="Phone Number (optional — links app account)"
                  className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all"
                />
              )}

              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="w-full bg-zinc-900 border border-zinc-800 text-white placeholder:text-white/80 px-4 py-3 rounded-xl text-xs font-semibold focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400 transition-all pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-white hover:text-white transition-colors"
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button disabled={loading} type="submit" className="w-full mt-2 py-3 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl transition-all text-xs flex justify-center items-center h-[44px] shadow-lg shadow-amber-900/20 hover:-translate-y-0.5 active:translate-y-0">
                {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : (isLogin ? "Log In" : "Register")}
              </button>
            </form>
          )}

          <p className="text-white/80 text-[10px] text-center leading-relaxed mt-6 font-medium">
            By continuing, you accept our <a href="/page/terms" className="text-white/80 hover:underline">Terms of Service</a> & <a href="/page/privacy" className="text-white/80 hover:underline">Privacy Policy</a>.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ─── HEADER ─── */
const NAV_TABS: { label: string; tab: Tab; icon: React.ReactNode }[] = [
  { label: "Home", tab: "home", icon: null },
  { label: "TV Shows", tab: "tvshows", icon: <Tv className="w-3.5 h-3.5" /> },
  { label: "New & Hot", tab: "new", icon: <Flame className="w-3.5 h-3.5" /> },
];

export function PublicHeader({ activeTab, setActiveTab, onSignIn, onSignOut, user, onSubscribeClick }: {
  activeTab?: any; setActiveTab?: (t: any) => void; onSignIn?: () => void; onSignOut?: () => void; user?: any; onSubscribeClick?: () => void;
}) {
  const { settings } = useSettings();
  const navTabs = NAV_TABS;

  const [scrolled, setScrolled] = useState(false);
  const isSubscribed = isUserSubscribed(user);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [currLocation, setLocation] = useLocation();
  const searchString = useSearch();

  const currentQuery = new URLSearchParams(searchString).get("q") || "";
  const [searchTerm, setSearchTerm] = useState(currentQuery);
  const isBrowsePage = typeof window !== "undefined" && window.location.pathname.startsWith("/browse");
  const [searchOpen, setSearchOpen] = useState(() => !!currentQuery || isBrowsePage);

  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [readNotifications, setReadNotifications] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem("user_read_notifications");
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });
  const [clearedNotifications, setClearedNotifications] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem("user_cleared_notifications");
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });
  const { data: notifData, isLoading: isNotifLoading } = useGetPublicNotifications();

  const avatarRef = useRef<HTMLDivElement>(null);
  const notificationsRef = useRef<HTMLDivElement>(null);

  const { resolvedTheme } = useTheme();

  const getLogoUrl = () => {
    if (resolvedTheme === "dark" && settings.darkLogoUrl) return getImageUrl(settings.darkLogoUrl);
    if (resolvedTheme === "light" && settings.lightLogoUrl) return getImageUrl(settings.lightLogoUrl);
    if (settings.logoUrl) return getImageUrl(settings.logoUrl);
    return "/logo.png";
  };
  const logoUrl = getLogoUrl();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener("scroll", onScroll);
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setSearchTerm(currentQuery);
    if (currentQuery || isBrowsePage) setSearchOpen(true);
  }, [currentQuery, isBrowsePage]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (avatarRef.current && !avatarRef.current.contains(e.target as Node)) setUserDropdownOpen(false);
      if (notificationsRef.current && !notificationsRef.current.contains(e.target as Node)) setNotificationsOpen(false);
      const searchContainer = document.getElementById("public-search-container");
      if (searchContainer && !searchContainer.contains(e.target as Node) && !searchTerm.trim() && !isBrowsePage) {
        setSearchOpen(false);
      }
    };
    if (userDropdownOpen || searchOpen || notificationsOpen) document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [userDropdownOpen, searchOpen, notificationsOpen, searchTerm, isBrowsePage]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setSearchTerm(val);
    setLocation(`/browse?q=${encodeURIComponent(val)}`, { replace: true });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (searchTerm.trim()) {
        setLocation(`/browse?q=${encodeURIComponent(searchTerm.trim())}`);
      } else {
        setLocation("/browse");
      }
    }
  };

  const handleClearSearch = () => {
    setSearchTerm("");
    if (!isBrowsePage) setSearchOpen(false);
    setLocation("/browse");
  };

  const rawNotifications: any[] = notifData?.data || [];
  const notifications = rawNotifications.filter((n: any) => !clearedNotifications.has(String(n._id || n.id)));
  const unreadCount = notifications.filter((n: any) => !readNotifications.has(String(n._id || n.id))).length;

  const handleToggleNotifications = () => {
    setNotificationsOpen((o) => !o);
  };

  const handleMarkAllRead = () => {
    const allIds = new Set(notifications.map((n: any) => String(n._id || n.id)));
    setReadNotifications(allIds);
    try {
      localStorage.setItem("user_read_notifications", JSON.stringify(Array.from(allIds)));
    } catch {}
  };

  const handleClearAll = () => {
    const allIds = new Set([...Array.from(clearedNotifications), ...rawNotifications.map((n: any) => String(n._id || n.id))]);
    setClearedNotifications(allIds);
    try {
      localStorage.setItem("user_cleared_notifications", JSON.stringify(Array.from(allIds)));
    } catch {}
  };

  const handleDismissNotification = (nid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setClearedNotifications((prev) => {
      const next = new Set(prev);
      next.add(nid);
      try {
        localStorage.setItem("user_cleared_notifications", JSON.stringify(Array.from(next)));
      } catch {}
      return next;
    });
  };

  const handleNotificationClick = (nid: string) => {
    setReadNotifications((prev) => {
      const next = new Set(prev);
      next.add(nid);
      try {
        localStorage.setItem("user_read_notifications", JSON.stringify(Array.from(next)));
      } catch {}
      return next;
    });
  };

  return (
    <>
      <header className={`fixed top-0 left-0 right-0 z-50 transition-all duration-500 ${scrolled ? "bg-[#0a0a10]/95 backdrop-blur-md shadow-[0_2px_24px_rgba(0,0,0,0.85)] border-b border-white/5" : "bg-gradient-to-b from-[#030306]/95 via-[#030306]/40 to-transparent"}`}>
        <div className="px-3 sm:px-6 lg:px-10 xl:px-14">
          <div className="flex items-center justify-between h-[56px] sm:h-[60px] lg:h-[68px] gap-2">
            <div className="flex items-center gap-4 lg:gap-8 min-w-0">
              <Link href="/" className="flex items-center gap-2.5 flex-shrink-0 group max-w-[42vw] sm:max-w-none">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt={(!settings.platformName || settings.platformName.toLowerCase().includes("ashqe") || settings.platformName === "StreamIT") ? "Tataiya" : settings.platformName}
                    style={{
                      height: `${resolvedTheme === "light" ? (settings.lightLogoSize || 32) : (settings.darkLogoSize || 32)}px`,
                      maxHeight: `${Math.max(resolvedTheme === "light" ? (settings.lightLogoSize || 32) : (settings.darkLogoSize || 32), 48)}px`,
                    }}
                    className="w-auto object-contain group-hover:scale-105 transition-all"
                  />
                ) : (
                  <>
                    <div className="w-8 h-8 rounded-lg bg-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/50 group-hover:scale-105 transition-transform">
                      <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                    </div>
                    <span className="text-white font-bold text-xl tracking-tight hidden sm:block">
                      {(!settings.platformName || settings.platformName.toLowerCase().includes("ashqe") || settings.platformName === "StreamIT") ? "Tataiya" : settings.platformName}
                    </span>
                  </>
                )}
              </Link>

              <nav className="hidden lg:flex items-center gap-1">
            {navTabs.map(({ label, tab, icon }) => (
                  <button
                    key={tab}
                    onClick={() => {
                      if (tab === "tvshows") {
                        setLocation("/tv-shows");
                      } else {
                        if (currLocation !== "/") {
                          setLocation("/");
                        }
                        setActiveTab?.(tab);
                      }
                    }}
                    className={`relative flex items-center gap-1.5 px-3.5 py-2 text-[13.5px] font-bold rounded-lg transition-all duration-200 text-white hover:bg-white/10`}
                  >
                    {icon}
                    {label}
                    {activeTab === tab && (
                      <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-4 h-[2px] bg-amber-400 rounded-full" />
                    )}
                  </button>
                ))}
              </nav>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-2.5 min-w-0" id="public-search-container">
              <div className="relative flex items-center shrink-0">
                <div className={`flex items-center overflow-hidden transition-all duration-300 rounded-full border ${searchOpen ? "w-[min(11rem,42vw)] sm:w-52 bg-black/80 border-zinc-800" : "w-9 h-9 border-transparent"}`}>
                  {searchOpen && <Search className="absolute left-3 w-3.5 h-3.5 text-white/80 pointer-events-none" />}
                  {searchOpen ? (
                    <input
                      autoFocus
                      value={searchTerm}
                      onChange={handleSearchChange}
                      onKeyDown={handleSearchKeyDown}
                      placeholder="Search titles..."
                      className="w-full bg-transparent text-white text-xs pl-8 pr-7 py-2 focus:outline-none placeholder:text-white"
                    />
                  ) : (
                    <button onClick={() => { setSearchOpen(true); setLocation("/browse"); }} className="w-9 h-9 flex items-center justify-center text-white hover:text-white transition-colors rounded-full hover:bg-white/5" aria-label="Search">
                      <Search className="w-[17px] h-[17px]" />
                    </button>
                  )}
                  {searchOpen && <button onMouseDown={handleClearSearch} className="absolute right-2.5 text-white hover:text-white" aria-label="Clear search"><X className="w-3 h-3" /></button>}
                </div>
              </div>

              <div className="relative" ref={notificationsRef}>
                <button
                  onClick={handleToggleNotifications}
                  className="relative w-9 h-9 flex items-center justify-center text-white hover:text-white rounded-full hover:bg-white/5 transition-all"
                  aria-label="Notifications"
                >
                  <Bell className="w-[17px] h-[17px]" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] bg-amber-400 rounded-full border border-black flex items-center justify-center text-[8px] font-bold text-white px-0.5">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </button>
                {notificationsOpen && (
                  <>
                    {/* Mobile backdrop */}
                    <div
                      className="fixed inset-0 z-[70] bg-black/50 sm:hidden"
                      onClick={() => setNotificationsOpen(false)}
                    />
                    <div className="fixed left-3 right-3 top-[4.25rem] z-[80] max-h-[min(70vh,420px)] sm:absolute sm:inset-auto sm:left-auto sm:right-0 sm:top-[calc(100%+8px)] sm:w-[340px] sm:max-h-[360px] bg-[#0a0a0a]/98 backdrop-blur-xl border border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
                      <div className="p-3.5 border-b border-white/10 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-white font-bold text-sm truncate">Notifications</span>
                          {unreadCount > 0 && (
                            <span className="bg-amber-400 text-black text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0">
                              {unreadCount} new
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {notifications.length > 0 && (
                            <button
                              onClick={handleClearAll}
                              className="text-white/70 hover:text-white text-[11px] font-medium px-2 py-1 rounded-lg hover:bg-white/10 transition-colors whitespace-nowrap"
                            >
                              Clear all
                            </button>
                          )}
                          <button
                            onClick={() => setNotificationsOpen(false)}
                            className="w-8 h-8 flex items-center justify-center text-white/70 hover:text-white rounded-full hover:bg-white/5"
                            aria-label="Close"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <div className="max-h-[min(58vh,340px)] sm:max-h-[300px] overflow-y-auto divide-y divide-white/5 overscroll-contain">
                        {isNotifLoading ? (
                          <div className="p-6 text-center">
                            <div className="w-5 h-5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                            <p className="text-white/70 text-xs font-medium">Loading notifications…</p>
                          </div>
                        ) : notifications.length === 0 ? (
                          <div className="p-6 text-center">
                            <Bell className="w-8 h-8 text-white/60 mx-auto mb-2" />
                            <p className="text-white/70 text-xs font-medium">No notifications</p>
                          </div>
                        ) : (
                          notifications.map((n: any) => {
                            const nid = String(n._id || n.id);
                            const isRead = readNotifications.has(nid);
                            const timeStr = formatRelativeTime(n.createdAt || n.updatedAt);
                            return (
                              <div
                                key={nid}
                                className={`group relative p-3.5 transition-colors cursor-pointer ${isRead ? "hover:bg-white/5" : "bg-amber-400/5 hover:bg-amber-400/10"}`}
                                onClick={() => handleNotificationClick(nid)}
                              >
                                <div className="flex items-start gap-2 pr-6">
                                  {!isRead && <span className="mt-1.5 w-1.5 h-1.5 bg-amber-400 rounded-full shrink-0" />}
                                  <div className="min-w-0 flex-1">
                                    <p className="text-white text-xs font-bold leading-snug break-words">{n.title}</p>
                                    {n.text && (
                                      <p className="text-white/70 text-[11px] mt-1 leading-relaxed line-clamp-3 break-words">
                                        {n.text}
                                      </p>
                                    )}
                                    {timeStr && (
                                      <p className="text-white/50 text-[10px] mt-1.5 font-medium">{timeStr}</p>
                                    )}
                                  </div>
                                </div>
                                <button
                                  onClick={(e) => handleDismissNotification(nid, e)}
                                  className="absolute top-3 right-2.5 w-6 h-6 rounded-full flex items-center justify-center text-white/40 hover:text-white hover:bg-white/15 opacity-70 sm:opacity-0 group-hover:opacity-100 transition-all"
                                  title="Clear notification"
                                  aria-label="Clear notification"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="hidden sm:block w-px h-5 bg-zinc-800 mx-0.5" />

              {!isSubscribed && (
                <button
                  onClick={onSubscribeClick || (() => setLocation("/browse"))}
                  className="hidden sm:flex items-center gap-1.5 px-4 py-2 bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-full text-xs transition-all shadow-md shadow-amber-900/20 hover:-translate-y-0.5 active:translate-y-0"
                >
                  <Crown className="w-3.5 h-3.5" />
                  Subscribe
                </button>
              )}
              {isSubscribed && (
                <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold bg-amber-400/15 text-amber-300 border border-amber-400/30 capitalize">
                  <Crown className="w-3.5 h-3.5" />
                  {String(user?.subscriptionPlan || "standard")} plan
                </span>
              )}

              <div className="relative" ref={avatarRef}>
                <button
                  onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                  className="flex items-center gap-2 pl-1 pr-1.5 py-1 rounded-full hover:bg-white/5 transition-all ml-1"
                >
                  {user && user.avatar ? (
                    <img
                      src={getImageUrl(user.avatar)}
                      alt={user.name || "User"}
                      className="w-8 h-8 rounded-full object-cover flex-shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-amber-500 to-amber-800 flex items-center justify-center flex-shrink-0 uppercase font-bold text-xs text-black">
                      {user ? user.name?.[0] || "U" : <User className="w-4 h-4 text-white" />}
                    </div>
                  )}
                  <ChevronDown className={`w-3 h-3 text-white/80 hidden sm:block transition-transform duration-200 ${userDropdownOpen ? "rotate-180" : ""}`} />
                </button>
                {userDropdownOpen && <UserDropdown onSignIn={onSignIn} onSignOut={onSignOut} user={user} />}
              </div>

              <button className="lg:hidden ml-0.5 w-9 h-9 flex items-center justify-center text-white hover:text-white rounded-full hover:bg-white/5 transition-all" onClick={() => setMobileOpen(!mobileOpen)}>
                <div className="flex flex-col gap-[5px] w-5">
                  <span className={`block h-[1.5px] bg-current rounded-full transition-all duration-300 ${mobileOpen ? "rotate-45 translate-y-[6.5px]" : ""}`} />
                  <span className={`block h-[1.5px] bg-current rounded-full transition-all duration-300 ${mobileOpen ? "opacity-0 scale-x-0" : ""}`} />
                  <span className={`block h-[1.5px] bg-current rounded-full transition-all duration-300 ${mobileOpen ? "-rotate-45 -translate-y-[6.5px]" : ""}`} />
                </div>
              </button>
            </div>
          </div>
        </div>

        <div className={`lg:hidden overflow-hidden transition-all duration-300 ${mobileOpen ? "max-h-96 opacity-100" : "max-h-0 opacity-0"}`}>
          <div className="bg-[#0a0a10]/98 backdrop-blur-md border-t border-zinc-800 px-3 sm:px-4 py-3 space-y-1.5">
            {navTabs.map(({ label, tab, icon }) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  if (tab === "tvshows") {
                    setLocation("/tv-shows");
                  } else {
                    if (currLocation !== "/") {
                      setLocation("/");
                    }
                    setActiveTab?.(tab);
                  }
                  setMobileOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-3.5 min-h-[48px] rounded-xl text-sm font-bold transition-all ${activeTab === tab ? "bg-amber-400/15 text-white" : "text-white hover:bg-white/10"}`}
              >
                {activeTab === tab && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 flex-shrink-0" />}
                {icon}
                {label}
              </button>
            ))}
            {!isSubscribed && (
              <button
                type="button"
                onClick={onSubscribeClick || (() => { setLocation("/browse"); setMobileOpen(false); })}
                className="w-full mt-2 py-3.5 min-h-[48px] bg-amber-400 hover:bg-amber-500 text-black font-bold rounded-xl text-sm transition-all flex items-center justify-center gap-2"
              >
                <Crown className="w-4 h-4" /> Subscribe Now
              </button>
            )}
          </div>
        </div>
      </header>
    </>
  );
}

/* ─── FOOTER SOCIAL ICONS ─── */
type SocialBrand = "facebook" | "x" | "youtube" | "instagram";

function SocialBrandIcon({ brand }: { brand: SocialBrand }) {
  if (brand === "facebook") {
    return (
      <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
        <circle cx="12" cy="12.044" r="12" fill="#ffffff" />
        <path
          fill="#1877F2"
          d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"
        />
      </svg>
    );
  }

  if (brand === "instagram") {
    return (
      <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
        <defs>
          <radialGradient id="tataiya-footer-instagram" cx="30%" cy="107%" r="150%">
            <stop offset="0%" stopColor="#fdf497" />
            <stop offset="5%" stopColor="#fdf497" />
            <stop offset="45%" stopColor="#fd5949" />
            <stop offset="60%" stopColor="#d6249f" />
            <stop offset="90%" stopColor="#285AEB" />
          </radialGradient>
        </defs>
        <rect width="24" height="24" fill="url(#tataiya-footer-instagram)" />
        <path
          fill="#ffffff"
          fillRule="evenodd"
          transform="translate(2.4 2.4) scale(0.8)"
          d="M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077"
        />
      </svg>
    );
  }

  if (brand === "youtube") {
    return (
      <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
        <path
          fill="#FF0000"
          d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"
        />
        <path fill="#ffffff" d="M9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#ffffff" />
      <path
        fill="#000000"
        transform="translate(4.7 4.7) scale(0.61)"
        d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"
      />
    </svg>
  );
}

const SOCIAL_HOVER: Record<SocialBrand, string> = {
  facebook: "hover:shadow-[0_6px_16px_rgba(24,119,242,0.45)]",
  instagram: "hover:shadow-[0_6px_16px_rgba(214,36,159,0.45)]",
  youtube: "hover:shadow-[0_6px_16px_rgba(255,0,0,0.4)]",
  x: "hover:shadow-[0_6px_16px_rgba(255,255,255,0.2)]",
};

/* ─── FOOTER ─── */
export function PublicFooter() {
  const { settings } = useSettings();
  const { resolvedTheme } = useTheme();
  const [, setLocation] = useLocation();

  const { data: pagesData } = useGetPages({ limit: 50 });
  const pages: any[] = (pagesData?.data || []).filter((p: any) => 
    (p.status === "published" || !p.status) &&
    p.title && p.title.trim() !== "" &&
    p.slug && p.slug.trim() !== "" &&
    p.slug !== "faq" && p.slug !== "help"
  );

  const getLogoUrl = () => {
    if (resolvedTheme === "dark" && settings.darkLogoUrl) return getImageUrl(settings.darkLogoUrl);
    if (resolvedTheme === "light" && settings.lightLogoUrl) return getImageUrl(settings.lightLogoUrl);
    if (settings.logoUrl) return getImageUrl(settings.logoUrl);
    return "/logo.png";
  };
  const logoUrl = getLogoUrl();

  const socialLinks = ([
    { brand: "facebook" as const, label: "Facebook", url: settings.facebookUrl },
    { brand: "x" as const, label: "X", url: settings.twitterUrl },
    { brand: "youtube" as const, label: "YouTube", url: settings.youtubeUrl },
    { brand: "instagram" as const, label: "Instagram", url: settings.instagramUrl },
  ]).filter((link) => link.url.trim() !== "");

  return (
    <footer className="bg-[#040407] border-t border-zinc-900 mt-20 pt-16 pb-10">
      <div className="px-6 sm:px-10 lg:px-14 max-w-7xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-10 lg:gap-8 mb-12">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt={settings.platformName || "StreamIT"}
                  style={{
                    height: `${resolvedTheme === "light" ? (settings.lightLogoSize || 36) : (settings.darkLogoSize || 36)}px`,
                    maxHeight: `${Math.max(resolvedTheme === "light" ? (settings.lightLogoSize || 36) : (settings.darkLogoSize || 36), 56)}px`,
                  }}
                  className="w-auto object-contain transition-all"
                />
              ) : (
                <>
                  <div className="w-8 h-8 rounded-lg bg-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/40">
                    <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                  </div>
                  <span className="text-white font-bold text-xl tracking-tight">{(settings.platformName || "Tataiya").replace(/Ashqe/gi, "Tataiya")}</span>
                </>
              )}
            </div>
            <p className="text-white text-xs leading-relaxed max-w-xs">{(settings.siteDescription || "Your premium OTT destination for movies.").replace(/Ashqe/gi, "Tataiya")}</p>
            <div className="flex items-center gap-2 pt-2">
              {socialLinks.map((s) => (
                <a
                  key={s.brand}
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={s.label}
                  title={s.label}
                  className={`w-8 h-8 inline-flex items-center justify-center rounded-xl overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-2 focus-visible:ring-offset-[#040407] ${SOCIAL_HOVER[s.brand]}`}
                >
                  <SocialBrandIcon brand={s.brand} />
                </a>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            <h4 className="text-white font-bold text-[11px] tracking-widest uppercase">Browse Catalog</h4>
            <ul className="space-y-2.5">
              {[
                ...(settings.moduleMovies !== false ? [{ label: "Movies", href: "/browse" }] : []),
                { label: "New & Hot", href: "/browse" },
              ].map((itm) => (
                <li key={itm.label}>
                  <button onClick={() => setLocation(itm.href)} className="text-white hover:text-white text-xs font-semibold transition-colors text-left">{itm.label}</button>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <h4 className="text-white font-bold text-[11px] tracking-widest uppercase">Help & Info</h4>
            <ul className="grid grid-cols-2 gap-x-6 gap-y-2.5">
              {pages.length > 0 ? pages.map((p: any) => (
                <li key={p.slug || p.id}>
                  <button 
                    onClick={() => {
                      if (p.slug === "faq" || p.slug === "help") {
                        setLocation("/help-support");
                      } else {
                        setLocation(`/page/${p.slug}`);
                      }
                    }} 
                    className="text-white hover:text-white text-xs font-semibold transition-colors text-left truncate max-w-full" 
                    title={p.title}
                  >
                    {p.title}
                  </button>
                </li>
              )) : (
                <li className="text-white text-xs col-span-2">No pages available</li>
              )}
            </ul>
          </div>

          <div className="space-y-4">
            <h4 className="text-white font-bold text-[11px] tracking-widest uppercase">Contact Info</h4>
            <ul className="space-y-3 text-white text-xs">
              {settings.contactNo && (
                <li className="flex flex-col gap-0.5">
                  <span className="text-white/75 font-semibold uppercase tracking-wider text-[9px]">Phone</span>
                  <span className="font-medium text-white/80 text-[11px]">{settings.contactNo}</span>
                </li>
              )}
              {settings.inquiryEmail && (
                <li className="flex flex-col gap-0.5">
                  <span className="text-white/75 font-semibold uppercase tracking-wider text-[9px]">Email</span>
                  <a href={`mailto:${settings.inquiryEmail}`} className="font-medium text-white/80 text-[11px] hover:text-primary transition-colors truncate block max-w-full">{settings.inquiryEmail}</a>
                </li>
              )}
              <li className="text-white text-[10px] mt-2 font-medium leading-relaxed pt-2 border-t border-zinc-900">
                Support Hours:<br />
                Mon - Sat: 9:00 AM - 6:00 PM
              </li>
            </ul>
          </div>
        </div>

        <div className="pt-8 border-t border-zinc-900 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-white/80 text-xs font-medium">{(settings.copyrightText || "© 2026 Tataiya. All Rights Reserved.").replace(/Ashqe/gi, "Tataiya").replace(/StreamIT/gi, "Tataiya")}</p>
          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-5 gap-y-2">
            {pages.map((p: any) => (
              <button 
                key={p.slug || p.id} 
                onClick={() => {
                  if (p.slug === "faq" || p.slug === "help") {
                    setLocation("/help-support");
                  } else {
                    setLocation(`/page/${p.slug}`);
                  }
                }} 
                className="text-white/80 hover:text-white text-[11px] font-bold transition-colors whitespace-nowrap"
              >
                {p.title}
              </button>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}

/* ─── MAIN PAGE ─── */
export default function StreamingHomePage() {
  const [, setLocation] = useLocation();
  const [activeTab, setActiveTab] = useState<Tab>("home");
  const [showSignIn, setShowSignIn] = useState(false);
  const [user, setUser] = useState<any>(null);
  const [toastMsg, setToastMsg] = useState("");
  const [plansModalOpen, setPlansModalOpen] = useState(false);
  const [selectedReqPlan, setSelectedReqPlan] = useState<string | undefined>(undefined);
  const [pendingPlay, setPendingPlay] = useState<any>(null);
  const [showPreroll, setShowPreroll] = useState(false);

  // Prefetch player ads so we know if pre-roll exists before showing it
  const { data: playerAdsData } = useGetPublicAds({ placement: 'Player' });
  const { settings } = useSettings();
  const showMovieSection = settings.moduleMovies !== false;
  const hasPlayerAds = (playerAdsData?.data?.length ?? 0) > 0 || !!settings?.vastPrerollUrl;

  const { data: homeData } = useGetWebHome();
  const rawBanners = homeData?.heroContent || [];
  const hasHeroForTab = useMemo(() => {
    if (activeTab === "home" || activeTab === "new") return rawBanners.length > 0;
    if (activeTab === "movies" && showMovieSection) return rawBanners.some((b: any) => b.type === "movie" || b.contentType === "movie");
    return false;
  }, [rawBanners, activeTab, showMovieSection]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(""), 3500);
  };

  useEffect(() => {
    if (!showMovieSection && activeTab === "movies") {
      setActiveTab("home");
    }
  }, [showMovieSection, activeTab]);

  useEffect(() => {
    const loadUser = () => {
      try {
        const storedUser = localStorage.getItem("appUser") || localStorage.getItem("user");
        if (storedUser) setUser(JSON.parse(storedUser));
        else setUser(null);
      } catch (e) { /* ignore */ }
    };
    loadUser();

    // Always refresh subscription from API so admin-activated plans show immediately
    const refreshSubscription = async () => {
      const token = localStorage.getItem("appAccessToken") || localStorage.getItem("accessToken");
      if (!token) return;
      try {
        const res = await getAppProfile();
        const profile = res?.data?.user || res?.data?.profile || res?.data;
        if (!profile) return;
        const next = persistAppUser({
          id: profile.id || profile._id,
          name: profile.name,
          avatar: profile.avatar || null,
          email: profile.email || null,
          subscriptionPlan: profile.subscriptionPlan || "free",
          subscriptionStatus: profile.subscriptionStatus || (profile.subscription ? "active" : "inactive"),
          subscriptionExpiry: profile.subscriptionExpiry || null,
          subscription: !!profile.subscription,
        });
        setUser(next);
      } catch {
        /* keep cached user */
      }
    };
    refreshSubscription();

    window.addEventListener("user-updated", loadUser);
    window.addEventListener("focus", refreshSubscription);
    return () => {
      window.removeEventListener("user-updated", loadUser);
      window.removeEventListener("focus", refreshSubscription);
    };
  }, []);

  useEffect(() => {
    const tabNames: Record<string, string> = {
      home: "Home",
      movies: "Movies",
      new: "New & Hot",
    };
    const titleName = tabNames[activeTab] || "Home";
    const appName = settings?.platformName || "Flipshorts";
    document.title = `${titleName} | ${appName}`;
  }, [activeTab, settings?.platformName]);

  const handleSignOut = async () => {
    await logoutAppUser();
    setUser(null);
    window.location.reload();
  };

  const isSubscribed = isUserSubscribed(user);

  const navigateToContent = useCallback((item: any) => {
    if (item.ctaLink) {
      if (item.ctaLink.startsWith("http")) {
        window.open(item.ctaLink, "_blank");
      } else {
        setLocation(item.ctaLink);
      }
      return;
    }
    const id = item.contentId || item.id || item._id;
    const isShow = item.type === "show" || item.contentType === "tvShow" || item._webKind === "show";
    setLocation(isShow ? `/tv-shows/${id}` : `/movie/${id}`);
  }, [setLocation]);

  const handlePlay = useCallback((item: any) => {
    // Enforce subscription plan limits before playback
    if (!canPlayMovie(item, user)) {
      const planRequired = String(item?.planRequired || "free").toLowerCase().trim();
      const reqKey = planRequired.includes("vip")
        ? "vip"
        : planRequired.includes("premium")
        ? "premium"
        : planRequired.includes("standard")
        ? "standard"
        : planRequired.includes("basic")
        ? "basic"
        : "free";
      setSelectedReqPlan(reqKey);
      setPlansModalOpen(true);
      return;
    }
    // Show pre-roll ad before navigation (only when plan still has ads)
    const showAds = hasPlayerAds && (!isSubscribed || userPlanLevel(user) < 2);
    if (showAds) {
      setPendingPlay(item);
      setShowPreroll(true);
    } else {
      navigateToContent(item);
    }
  }, [hasPlayerAds, isSubscribed, navigateToContent, user]);

  const handlePrerollFinished = useCallback(() => {
    setShowPreroll(false);
    if (pendingPlay) {
      navigateToContent(pendingPlay);
      setPendingPlay(null);
    }
  }, [pendingPlay, navigateToContent]);

  return (
    <div className="min-h-screen bg-[#030306] font-sans selection:bg-amber-400/30 text-white pb-20 sm:pb-0 overflow-x-hidden">
      <PublicHeader
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onSignIn={() => setShowSignIn(true)}
        onSignOut={handleSignOut}
        user={user}
        onSubscribeClick={() => {
          setSelectedReqPlan(undefined);
          setPlansModalOpen(true);
        }}
      />

      <main>
        <Hero
          activeTab={activeTab}
          onPlay={handlePlay}
          onSubscribeClick={() => {
            setSelectedReqPlan(undefined);
            setPlansModalOpen(true);
          }}
          isSubscribed={isSubscribed}
        />
        {!hasHeroForTab && <div className="h-20" />}

        {activeTab === "home" && (
          <HomeTab
            onPlay={handlePlay}
            onSubscribeClick={() => {
              setSelectedReqPlan(undefined);
              setPlansModalOpen(true);
            }}
            isSubscribed={isSubscribed}
            user={user}
            onSignIn={() => setShowSignIn(true)}
          />
        )}
        {activeTab === "new" && <NewHotTab onPlay={handlePlay} showToast={showToast} />}
      </main>

      <PublicFooter />

      {/* ── PRE-ROLL AD OVERLAY ── */}
      {showPreroll && (
        <div className="fixed inset-0 z-[400] bg-black">
          <PlayerPrerollAd onFinished={handlePrerollFinished} />
        </div>
      )}

      {showSignIn && <SignInModal onClose={() => setShowSignIn(false)} />}

      <SubscriptionPlansModal
        isOpen={plansModalOpen}
        onClose={() => {
          setPlansModalOpen(false);
          setSelectedReqPlan(undefined);
        }}
        requiredPlan={selectedReqPlan}
      />

      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-[300] bg-[#0c0c14]/95 border border-amber-400/40 px-5 py-3.5 rounded-xl shadow-2xl flex items-center gap-3 animate-in fade-in slide-in-from-bottom-5 duration-300">
          <div className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
          <span className="text-white text-xs font-bold">{toastMsg}</span>
        </div>
      )}

      <style>{`
        html { scroll-behavior: smooth; }
        * { scrollbar-width: none; }
        *::-webkit-scrollbar { display: none; }
        body { background: #030306; }
      `}</style>
    </div>
  );
}
