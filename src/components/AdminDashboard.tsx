import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  ArrowLeft,
  Users,
  Briefcase,
  Search,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  Clock,
  Calendar,
} from 'lucide-react';
import { collection, onSnapshot } from 'firebase/firestore';
import {
  db,
  AdminPortalData,
  AdminUserRecord,
  AdminSnapshotData,
  fetchAccurateAdminData,
  syncAdminDailySnapshot,
  getLocalDateKey,
  getMsUntilNextMidnight,
} from '../lib/firebase';
import { GigItem, MatchRecord, UserProfile } from '../types';
import { formatWithCurrency } from '../lib/currency';

interface AdminDashboardProps {
  onBackToApp: () => void;
  matches: MatchRecord[];
  currentProfile: UserProfile;
  jobs?: GigItem[];
  candidates?: GigItem[];
  currency?: string;
}

function formatSyncTime(ms: number | null): string {
  if (!ms) return 'Syncing...';
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return 'Just now';
  }
}

export function AdminDashboard({
  onBackToApp,
  currency = '$',
}: AdminDashboardProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [allUsers, setAllUsers] = useState<AdminUserRecord[]>([]);
  const [standaloneGigs, setStandaloneGigs] = useState<GigItem[]>([]);
  const [platformMatchesCount, setPlatformMatchesCount] = useState<number>(0);
  const [totalAdUnlocks, setTotalAdUnlocks] = useState<number>(0);
  const [totalVisits, setTotalVisits] = useState<number>(0);
  const [recentSnapshots, setRecentSnapshots] = useState<AdminSnapshotData[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [lastSyncedDateKey, setLastSyncedDateKey] = useState<string>(() => getLocalDateKey());
  const [isSyncing, setIsSyncing] = useState<boolean>(true);

  const offersScrollRef = useRef<HTMLDivElement>(null);
  const wantsScrollRef = useRef<HTMLDivElement>(null);
  const usersScrollRef = useRef<HTMLDivElement>(null);

  const handleScroll = (ref: React.RefObject<HTMLDivElement | null>, direction: 'up' | 'down') => {
    if (ref.current) {
      ref.current.scrollBy({ top: direction === 'down' ? 90 : -90, behavior: 'smooth' });
    }
  };

  const applyPortalData = useCallback((data: AdminPortalData) => {
    setAllUsers(data.users);
    setStandaloneGigs(data.standaloneGigs);
    setPlatformMatchesCount(data.matchesMade);
    setTotalAdUnlocks(data.totalAdUnlocks);
    setTotalVisits(data.totalVisits);
    setRecentSnapshots(data.recentSnapshots);
    setLastSyncedAt(data.syncedAtMs);
    setLastSyncedDateKey(data.dateKey);
  }, []);

  const refreshAndPersistDailySnapshot = useCallback(async () => {
    setIsSyncing(true);
    try {
      const data = await syncAdminDailySnapshot(true);
      applyPortalData(data);
      try {
        localStorage.setItem('gigly_last_admin_snapshot_date', data.dateKey);
      } catch {}
    } catch {
      try {
        const fallbackData = await fetchAccurateAdminData(false);
        applyPortalData(fallbackData);
      } catch {}
    } finally {
      setIsSyncing(false);
    }
  }, [applyPortalData]);

  // 1. Initial server sync + real-time listeners on Firestore collections
  useEffect(() => {
    refreshAndPersistDailySnapshot();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLiveRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(async () => {
        try {
          const fresh = await fetchAccurateAdminData(false);
          applyPortalData(fresh);
        } catch {}
      }, 250);
    };

    const unsubs: Array<() => void> = [];
    try {
      unsubs.push(onSnapshot(collection(db, 'users'), scheduleLiveRefresh, () => {}));
      unsubs.push(onSnapshot(collection(db, 'matches'), scheduleLiveRefresh, () => {}));
      unsubs.push(onSnapshot(collection(db, 'swipeQuotas'), scheduleLiveRefresh, () => {}));
    } catch {}

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubs.forEach((u) => u());
    };
  }, [refreshAndPersistDailySnapshot, applyPortalData]);

  // 2. Automatic daily 12:00 AM scheduler + focus day-rollover check
  useEffect(() => {
    let midnightTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleMidnightSync = () => {
      const delayMs = getMsUntilNextMidnight();
      midnightTimer = setTimeout(async () => {
        await refreshAndPersistDailySnapshot();
        scheduleMidnightSync();
      }, delayMs);
    };

    scheduleMidnightSync();

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        const currentKey = getLocalDateKey();
        if (currentKey !== lastSyncedDateKey) {
          refreshAndPersistDailySnapshot();
        }
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [lastSyncedDateKey, refreshAndPersistDailySnapshot]);

  const activeUsersCount = allUsers.filter((u) => u.isActive).length;
  const inactiveUsersCount = allUsers.length - activeUsersCount;
  const freelancersCount = allUsers.filter((u) => u.role === 'freelancer').length;
  const businessesCount = allUsers.filter((u) => u.role === 'business').length;

  const stats = {
    totalVisits,
    totalUsers: allUsers.length,
    activeUsers: activeUsersCount,
    inactiveUsers: inactiveUsersCount,
    freelancers: freelancersCount,
    businesses: businessesCount,
    matchesMade: platformMatchesCount,
  };

  // 3. Accurately calculate Services Freelancers are Offering (no double counting)
  const servicesOffered = useMemo(() => {
    const counts: Record<string, number> = {};
    let totalCount = 0;

    allUsers
      .filter((u) => u.role === 'freelancer')
      .forEach((u) => {
        if (Array.isArray(u.skills) && u.skills.length > 0) {
          u.skills.forEach((skill) => {
            const trimmed = skill.trim();
            if (trimmed) {
              counts[trimmed] = (counts[trimmed] || 0) + 1;
              totalCount++;
            }
          });
        } else if (u.category) {
          counts[u.category] = (counts[u.category] || 0) + 1;
          totalCount++;
        }
      });

    standaloneGigs
      .filter((g) => g.type === 'candidate')
      .forEach((c) => {
        if (Array.isArray(c.tags) && c.tags.length > 0) {
          c.tags.forEach((tag) => {
            const trimmed = tag.trim();
            if (trimmed) {
              counts[trimmed] = (counts[trimmed] || 0) + 1;
              totalCount++;
            }
          });
        } else if (c.category) {
          counts[c.category] = (counts[c.category] || 0) + 1;
          totalCount++;
        }
      });

    if (totalCount === 0) return [];

    const items = Object.entries(counts).map(([name, count]) => ({
      name,
      count,
      percent: Math.round((count / totalCount) * 100),
    }));

    items.sort((a, b) => b.count - a.count || b.percent - a.percent);

    const currentSum = items.reduce((acc, curr) => acc + curr.percent, 0);
    if (items.length > 0 && currentSum !== 100 && currentSum > 0) {
      items[0].percent += 100 - currentSum;
    }

    return items;
  }, [allUsers, standaloneGigs]);

  // 4. Accurately calculate Services Businesses Want (no double counting)
  const servicesWanted = useMemo(() => {
    const counts: Record<string, number> = {};
    let totalCount = 0;

    allUsers
      .filter((u) => u.role === 'business')
      .forEach((u) => {
        if (Array.isArray(u.skills) && u.skills.length > 0) {
          u.skills.forEach((skill) => {
            const trimmed = skill.trim();
            if (trimmed) {
              counts[trimmed] = (counts[trimmed] || 0) + 1;
              totalCount++;
            }
          });
        } else if (u.category) {
          counts[u.category] = (counts[u.category] || 0) + 1;
          totalCount++;
        }
      });

    standaloneGigs
      .filter((g) => g.type === 'job')
      .forEach((j) => {
        if (Array.isArray(j.tags) && j.tags.length > 0) {
          j.tags.forEach((tag) => {
            const trimmed = tag.trim();
            if (trimmed) {
              counts[trimmed] = (counts[trimmed] || 0) + 1;
              totalCount++;
            }
          });
        } else if (j.category) {
          counts[j.category] = (counts[j.category] || 0) + 1;
          totalCount++;
        }
      });

    if (totalCount === 0) return [];

    const items = Object.entries(counts).map(([name, count]) => ({
      name,
      count,
      percent: Math.round((count / totalCount) * 100),
    }));

    items.sort((a, b) => b.count - a.count || b.percent - a.percent);

    const currentSum = items.reduce((acc, curr) => acc + curr.percent, 0);
    if (items.length > 0 && currentSum !== 100 && currentSum > 0) {
      items[0].percent += 100 - currentSum;
    }

    return items;
  }, [allUsers, standaloneGigs]);

  // Registered users table list
  const registeredUsers = useMemo(() => {
    return allUsers.map((u) => ({
      id: u.docId,
      name: u.name || 'Member',
      roleTitle: u.roleTitle || '',
      email: u.email || 'No email',
      role: u.role || 'freelancer',
      rateOrBudget: u.rateOrBudget || 'Standard',
      status: u.isActive ? 'Active' : 'Inactive',
      isActive: u.isActive,
      joined: u.joinedLabel || 'Registered',
    }));
  }, [allUsers]);

  const q = searchTerm.trim().toLowerCase();
  const filteredUsers = registeredUsers.filter(
    (u) =>
      !q ||
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.role.toLowerCase().includes(q) ||
      u.status.toLowerCase().includes(q) ||
      u.roleTitle.toLowerCase().includes(q)
  );

  return (
    <div className="w-full max-w-[680px] mx-auto min-h-screen p-4 sm:p-6 pb-20 select-none">
      {/* Header */}
      <div className="flex items-center justify-between mb-4 pb-4 border-b-2 border-dashed border-black/15">
        <div className="flex items-center gap-3">
          <button
            onClick={onBackToApp}
            title="Back to login"
            className="w-10 h-10 rounded-full bg-white border-2 border-black flex items-center justify-center shadow-[2px_2px_0px_0px_#000] hover:translate-y-[-1px] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5 text-black" />
          </button>
          <div>
            <h1 className="font-display font-[800] text-[22px] text-black flex items-center gap-2">
              <span>📊 Gigly Admin</span>
              <span className="px-2 py-0.5 rounded-full bg-[#FFC629] border border-black text-[10px] font-bold">
                Live
              </span>
            </h1>
            <p className="text-[12px] font-semibold text-[#6E6E6E]">
              Live accounts, platform metrics &amp; 12:00 AM daily sync
            </p>
          </div>
        </div>

        <button
          onClick={onBackToApp}
          className="px-4 py-2 bg-white text-black font-display font-bold text-[12.5px] rounded-full border-2 border-black shadow-[2px_2px_0px_0px_#000] hover:bg-[#FFC629] transition-colors cursor-pointer"
        >
          Back to Login
        </button>
      </div>

      {/* Daily 12:00 AM Auto-Sync Banner */}
      <div className="mb-5 p-3.5 bg-[#FFF9E6] border-[2.5px] border-black rounded-[18px] shadow-[3px_4px_0px_0px_#000] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-[#FFC629] border-2 border-black flex items-center justify-center flex-shrink-0">
            <Clock className="w-4 h-4 text-black stroke-[2.5]" />
          </div>
          <div>
            <div className="font-display font-[800] text-[13px] text-black">
              Daily 12:00 AM Auto-Sync Active
            </div>
            <div className="text-[11px] font-semibold text-[#4A4A4A]">
              Last synced: <strong className="text-black">{formatSyncTime(lastSyncedAt)}</strong> ({lastSyncedDateKey}) · Next auto-sync at 12:00 AM
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={isSyncing}
          onClick={refreshAndPersistDailySnapshot}
          className="py-1.5 px-3.5 bg-black text-[#FFC629] font-display font-[800] text-[11.5px] rounded-full border-2 border-black shadow-[2px_2px_0px_0px_#000] hover:bg-[#222] disabled:opacity-60 cursor-pointer flex items-center justify-center gap-1.5 flex-shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          <span>{isSyncing ? 'Syncing...' : 'Sync now'}</span>
        </button>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        <div className="bg-white border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-black block tabular-nums">
            {stats.totalUsers}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Current Accounts
          </span>
        </div>

        <div className="bg-[#E6F7ED] border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-[#0D6832] block tabular-nums">
            {stats.activeUsers}
          </span>
          <span className="text-[11px] font-bold text-[#0D6832] uppercase tracking-wider">
            Active Profiles
          </span>
        </div>

        <div className="bg-[#F5F5F0] border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-[#4A4A4A] block tabular-nums">
            {stats.inactiveUsers}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Inactive Profiles
          </span>
        </div>

        <div className="bg-white border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-black block tabular-nums">
            {stats.freelancers}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Freelancers
          </span>
        </div>

        <div className="bg-white border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-black block tabular-nums">
            {stats.businesses}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Businesses
          </span>
        </div>

        <div className="bg-white border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-black block tabular-nums">
            {stats.matchesMade}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Matches Made
          </span>
        </div>

        <div className="bg-white border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000]">
          <span className="text-[24px] font-display font-[800] text-black block tabular-nums">
            {stats.totalVisits}
          </span>
          <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider">
            Total Visits
          </span>
        </div>

        <div className="bg-[#FFF9E6] border-[2.5px] border-black rounded-[18px] p-4 shadow-[3px_4px_0px_0px_#000] col-span-1 sm:col-span-2 flex items-center justify-between gap-2">
          <div>
            <span className="text-[11px] font-bold text-[#6E6E6E] uppercase tracking-wider block">
              Rewarded Ad Unlocks
            </span>
            <span className="text-[11.5px] font-semibold text-[#4A4A4A]">
              Completed +5 swipe unlocks
            </span>
          </div>
          <span className="text-[24px] font-display font-[800] text-black tabular-nums">
            {totalAdUnlocks}
          </span>
        </div>
      </div>

      {/* Visual Analytics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
        {/* Offered Skills */}
        <div className="bg-white border-[2.5px] border-black rounded-[20px] p-5 shadow-[4px_5px_0px_0px_#000]">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-display font-[800] text-[14px] text-black">
              Services Freelancers are Offering
            </h3>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleScroll(offersScrollRef, 'up')}
                className="w-6 h-6 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Up"
              >
                <ChevronUp className="w-3.5 h-3.5 text-black" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll(offersScrollRef, 'down')}
                className="w-6 h-6 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Down"
              >
                <ChevronDown className="w-3.5 h-3.5 text-black" />
              </button>
            </div>
          </div>
          <div ref={offersScrollRef} className="h-[160px] overflow-y-auto custom-scrollbar-y force-scrollbar-y pr-2 space-y-2.5">
            {servicesOffered.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-3">
                <div className="w-8 h-8 rounded-full bg-[#FFF9E6] border border-black flex items-center justify-center mb-1.5">
                  <Briefcase className="w-4 h-4 text-black" />
                </div>
                <div className="font-extrabold text-[12px] text-black">No freelancer services yet</div>
                <p className="text-[11px] font-medium text-[#6E6E6E] mt-0.5 max-w-[200px]">
                  Real-time figures will calculate as freelancers set up their profiles.
                </p>
              </div>
            ) : (
              servicesOffered.map((item) => (
                <div key={item.name}>
                  <div className="flex justify-between text-[12px] font-bold text-black mb-1">
                    <span className="truncate pr-2">{item.name}</span>
                    <span className="text-[#6E6E6E] font-extrabold flex-shrink-0">
                      {item.count > 1 ? `${item.count} · ` : ''}{item.percent}%
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-[#FFFCF5] border border-black rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#FFC629] border-r border-black"
                      style={{ width: `${Math.min(item.percent, 100)}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Wanted Skills */}
        <div className="bg-white border-[2.5px] border-black rounded-[20px] p-5 shadow-[4px_5px_0px_0px_#000]">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-display font-[800] text-[14px] text-black">
              Services Businesses Want
            </h3>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleScroll(wantsScrollRef, 'up')}
                className="w-6 h-6 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Up"
              >
                <ChevronUp className="w-3.5 h-3.5 text-black" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll(wantsScrollRef, 'down')}
                className="w-6 h-6 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Down"
              >
                <ChevronDown className="w-3.5 h-3.5 text-black" />
              </button>
            </div>
          </div>
          <div ref={wantsScrollRef} className="h-[160px] overflow-y-auto custom-scrollbar-y force-scrollbar-y pr-2 space-y-2.5">
            {servicesWanted.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-3">
                <div className="w-8 h-8 rounded-full bg-[#FFFCF5] border border-black flex items-center justify-center mb-1.5">
                  <Users className="w-4 h-4 text-black" />
                </div>
                <div className="font-extrabold text-[12px] text-black">No business requests yet</div>
                <p className="text-[11px] font-medium text-[#6E6E6E] mt-0.5 max-w-[200px]">
                  Real-time figures will calculate as businesses set up their profiles.
                </p>
              </div>
            ) : (
              servicesWanted.map((item) => (
                <div key={item.name}>
                  <div className="flex justify-between text-[12px] font-bold text-black mb-1">
                    <span className="truncate pr-2">{item.name}</span>
                    <span className="text-[#6E6E6E] font-extrabold flex-shrink-0">
                      {item.count > 1 ? `${item.count} · ` : ''}{item.percent}%
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-[#FFFCF5] border border-black rounded-full overflow-hidden">
                    <div
                      className="h-full bg-black"
                      style={{ width: `${Math.min(item.percent, 100)}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Users Table */}
      <div className="bg-white border-[2.5px] border-black rounded-[20px] p-5 shadow-[4px_5px_0px_0px_#000] mb-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <h3 className="font-display font-[800] text-[15px] text-black">
            Current Accounts ({filteredUsers.length})
          </h3>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 text-black absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search name, email, role, status..."
                className="pl-9 pr-3 py-1.5 bg-[#FFFCF5] border-[1.5px] border-black rounded-full text-[12px] font-semibold focus:outline-none focus:ring-2 focus:ring-[#FFC629]"
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleScroll(usersScrollRef, 'up')}
                className="w-7 h-7 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Table Up"
              >
                <ChevronUp className="w-4 h-4 text-black" />
              </button>
              <button
                type="button"
                onClick={() => handleScroll(usersScrollRef, 'down')}
                className="w-7 h-7 rounded-md bg-[#FFFCF5] border border-black flex items-center justify-center hover:bg-[#FFC629] active:scale-95 transition-all shadow-[1px_1px_0px_0px_#000] cursor-pointer"
                title="Scroll Table Down"
              >
                <ChevronDown className="w-4 h-4 text-black" />
              </button>
            </div>
          </div>
        </div>

        <div ref={usersScrollRef} className="h-[240px] overflow-y-auto custom-scrollbar-y force-scrollbar-y custom-scrollbar-x pr-1 pb-1">
          {filteredUsers.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-4 text-[#6E6E6E]">
              <Users className="w-6 h-6 text-black mb-1.5" />
              <p className="text-[12.5px] font-bold text-black">
                {searchTerm ? 'No matching accounts found' : 'No accounts registered yet'}
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-[12px]">
              <thead className="sticky top-0 z-10">
                <tr className="bg-[#FFC629] border-b-2 border-black font-display font-bold text-black shadow-sm">
                  <th className="p-2.5 rounded-l-lg">User</th>
                  <th className="p-2.5">Email</th>
                  <th className="p-2.5">Role</th>
                  <th className="p-2.5">Explore</th>
                  <th className="p-2.5">Rate/Budget</th>
                  <th className="p-2.5 rounded-r-lg">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/10">
                {filteredUsers.map((u) => (
                  <tr key={u.id} className="hover:bg-[#FFFCF5] transition-colors">
                    <td className="p-2.5 font-bold text-black">
                      <div>{u.name}</div>
                      {u.roleTitle && (
                        <div className="text-[10.5px] font-semibold text-[#6E6E6E] truncate max-w-[140px]">
                          {u.roleTitle}
                        </div>
                      )}
                    </td>
                    <td className="p-2.5 text-[#6E6E6E] font-medium">{u.email}</td>
                    <td className="p-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          u.role === 'freelancer'
                            ? 'bg-[#FFF9E6] border-black text-black'
                            : 'bg-black text-[#FFC629] border-black'
                        }`}
                      >
                        {u.role}
                      </span>
                    </td>
                    <td className="p-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          u.isActive
                            ? 'bg-[#E6F7ED] border-[#0D6832] text-[#0D6832]'
                            : 'bg-[#F3F4F6] border-gray-400 text-gray-600'
                        }`}
                      >
                        {u.status}
                      </span>
                    </td>
                    <td className="p-2.5 font-semibold text-black">
                      {formatWithCurrency(u.rateOrBudget, currency)}
                    </td>
                    <td className="p-2.5 text-[#6E6E6E] whitespace-nowrap">{u.joined}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Daily 12:00 AM Snapshot History */}
      {recentSnapshots.length > 0 && (
        <div className="bg-white border-[2.5px] border-black rounded-[20px] p-5 shadow-[4px_5px_0px_0px_#000]">
          <div className="flex items-center gap-2 mb-3">
            <Calendar className="w-4 h-4 text-black stroke-[2.5]" />
            <h3 className="font-display font-[800] text-[14.5px] text-black">
              Daily 12:00 AM Account Snapshots
            </h3>
          </div>
          <div className="overflow-x-auto custom-scrollbar-x">
            <table className="w-full text-left text-[11.5px]">
              <thead>
                <tr className="bg-[#FFF9E6] border-b-2 border-black font-display font-bold text-black">
                  <th className="p-2">Date</th>
                  <th className="p-2">Accounts</th>
                  <th className="p-2">Active</th>
                  <th className="p-2">Freelancers</th>
                  <th className="p-2">Businesses</th>
                  <th className="p-2">Matches</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/10">
                {recentSnapshots.slice(0, 7).map((snap) => (
                  <tr key={snap.date} className="hover:bg-[#FFFCF5]">
                    <td className="p-2 font-bold text-black whitespace-nowrap">{snap.date}</td>
                    <td className="p-2 font-extrabold text-black tabular-nums">{snap.totalUsers}</td>
                    <td className="p-2 font-bold text-[#0D6832] tabular-nums">{snap.activeUsers}</td>
                    <td className="p-2 font-semibold text-black tabular-nums">{snap.freelancers}</td>
                    <td className="p-2 font-semibold text-black tabular-nums">{snap.businesses}</td>
                    <td className="p-2 font-semibold text-black tabular-nums">{snap.matchesMade}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
