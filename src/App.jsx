import { useState, useEffect, useMemo } from 'react';
import { fetchRecentPapers, fetchAbstract } from './api/pubmed';
import { categorizePaper } from './utils/categorize';
import { subDays } from 'date-fns';
import {
  Search,
  ExternalLink,
  Calendar as CalendarIcon,
  RefreshCw,
  X,
  Activity,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  Star,
  Copy,
  Check,
  Sun,
  Moon,
} from 'lucide-react';

const CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'acl', label: 'ACL' },
  { id: 'meniscus', label: 'Meniscus' },
  { id: 'arthroplasty', label: 'TKA / UKA' },
  { id: 'cartilage', label: 'Cartilage' },
  { id: 'patellofemoral', label: 'PFJ' },
  { id: 'other', label: 'General' },
];

const JOURNAL_SHORT = {
  'Knee Surg Sports Traumatol Arthrosc': 'KSSTA',
  'Am J Sports Med': 'AJSM',
  'J Bone Joint Surg Am': 'JBJS Am',
  'J Am Acad Orthop Surg': 'JAAOS',
  'J Bone Jt Infect': 'JBJI',
};

function readStorageSet(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

function getInitialTheme() {
  try {
    const saved = localStorage.getItem('kr_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage access issues
  }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getScoreClass(score) {
  if (score >= 8) return 'score-high';
  if (score >= 5) return 'score-mid';
  return 'score-low';
}

function formatWeekLabel(label) {
  return String(label || '').replace(/^Week of\s+/i, '');
}

function parseAbstractBlocks(raw) {
  if (!raw) return [];
  let text = String(raw).trim();
  const doiIdx = text.indexOf('DOI:');
  if (doiIdx > 0 && doiIdx < 600) {
    const paragraphs = text.split(/\n\n+/);
    if (paragraphs.length > 2) {
      text = paragraphs.slice(2).join('\n\n');
    }
  }
  const sections = text.split(
    /(?=\b(?:BACKGROUND|PURPOSE|OBJECTIVE|INTRODUCTION|METHODS|RESULTS|CONCLUSION|CONCLUSIONS|LEVEL OF EVIDENCE):)/g
  );
  return sections
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const match = block.match(/^([A-Z\s]+):\s*([\s\S]*)$/);
      if (match) {
        return { heading: match[1].trim(), body: match[2].trim() };
      }
      return { heading: null, body: block };
    });
}

function JournalName({ name }) {
  const shortName = JOURNAL_SHORT[name] || name;
  return (
    <>
      <span className="j-full">{name}</span>
      <span className="j-short">{shortName}</span>
    </>
  );
}

function App() {
  const [papers, setPapers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isAiFeed, setIsAiFeed] = useState(true);

  const [feedHistory, setFeedHistory] = useState([]);
  const [selectedFeedFile, setSelectedFeedFile] = useState('weekly_feed.json');

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [selectedJournal, setSelectedJournal] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyHighImpact, setOnlyHighImpact] = useState(false);
  const [onlySaved, setOnlySaved] = useState(false);
  const [sortBy, setSortBy] = useState('relevance');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const [theme, setTheme] = useState(getInitialTheme);
  const [savedIds, setSavedIds] = useState(() => readStorageSet('kr_saved'));
  const [readIds, setReadIds] = useState(() => readStorageSet('kr_read'));

  const [selectedPaper, setSelectedPaper] = useState(null);
  const [modalTab, setModalTab] = useState('ai');
  const [abstractText, setAbstractText] = useState('');
  const [loadingAbstract, setLoadingAbstract] = useState(false);
  const [copiedId, setCopiedId] = useState(null);

  const isLocalhost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const [runningLocalScript, setRunningLocalScript] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('kr_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const loadAiFeed = async (filename = 'weekly_feed.json') => {
    setLoading(true);
    setError(null);
    setIsAiFeed(true);
    try {
      const feedPath = `${import.meta.env.BASE_URL}data/${filename}?t=${Date.now()}`;
      const res = await fetch(feedPath);
      if (!res.ok) throw new Error('Feed not generated yet');
      const data = await res.json();
      setPapers(Array.isArray(data) ? data : []);
    } catch (err) {
      console.log('No AI feed found, falling back to live fetch', err);
      setIsAiFeed(false);
      try {
        const end = new Date();
        const start = subDays(end, 7);
        const results = await fetchRecentPapers(start, end);
        setPapers(results.map((p) => ({ ...p, category: categorizePaper(p.title) })));
      } catch (liveErr) {
        console.error('Error loading live papers:', liveErr);
        setError('Failed to fetch papers. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const loadHistoryIndex = async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}data/feed_history.json?t=${Date.now()}`);
      if (res.ok) {
        const historyData = await res.json();
        setFeedHistory(historyData);
        if (historyData.length > 0) {
          setSelectedFeedFile(historyData[0].file);
        }
      }
    } catch (err) {
      console.log('No feed history found yet.', err);
    }
  };

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const historyRes = await fetch(`${import.meta.env.BASE_URL}data/feed_history.json?t=${Date.now()}`);
        if (!cancelled && historyRes.ok) {
          const historyData = await historyRes.json();
          if (!cancelled) {
            setFeedHistory(historyData);
            if (historyData.length > 0) {
              setSelectedFeedFile(historyData[0].file);
            }
          }
        }
      } catch (err) {
        console.log('No feed history found yet.', err);
      }

      try {
        const feedRes = await fetch(`${import.meta.env.BASE_URL}data/weekly_feed.json?t=${Date.now()}`);
        if (!feedRes.ok) throw new Error('Feed not generated yet');
        const data = await feedRes.json();
        if (!cancelled) {
          setIsAiFeed(true);
          setPapers(Array.isArray(data) ? data : []);
        }
      } catch (err) {
        console.log('No AI feed found, falling back to live fetch', err);
        if (!cancelled) {
          setIsAiFeed(false);
          try {
            const end = new Date();
            const start = subDays(end, 7);
            const results = await fetchRecentPapers(start, end);
            if (!cancelled) {
              setPapers(results.map((p) => ({ ...p, category: categorizePaper(p.title) })));
            }
          } catch (liveErr) {
            console.error('Error loading live papers:', liveErr);
            if (!cancelled) {
              setError('Failed to fetch papers. Please try again.');
            }
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, []);

  const kneePapers = useMemo(
    () => papers.filter((p) => p.is_knee_related !== false),
    [papers]
  );

  const categoryCounts = useMemo(() => {
    const counts = { all: kneePapers.length };
    CATEGORIES.forEach((c) => {
      if (c.id !== 'all') counts[c.id] = 0;
    });
    kneePapers.forEach((p) => {
      const cid = p.category?.id || 'other';
      counts[cid] = (counts[cid] || 0) + 1;
    });
    return counts;
  }, [kneePapers]);

  const journals = useMemo(
    () => [...new Set(kneePapers.map((p) => p.journal).filter(Boolean))].sort(),
    [kneePapers]
  );

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return kneePapers
      .filter((p) => {
        if (selectedCategory !== 'all' && p.category?.id !== selectedCategory) return false;
        if (selectedJournal !== 'all' && p.journal !== selectedJournal) return false;
        if (onlyHighImpact && (p.ai_relevance || 0) < 8) return false;
        if (onlySaved && !savedIds.has(p.id)) return false;
        if (q) {
          const haystack = [
            p.title,
            p.authors,
            p.journal,
            p.ai_summary,
            p.ai_clinical_implication,
            ...(p.ai_key_findings || []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'date') return new Date(b.date) - new Date(a.date);
        return (b.ai_relevance || 0) - (a.ai_relevance || 0);
      });
  }, [kneePapers, selectedCategory, selectedJournal, onlyHighImpact, onlySaved, savedIds, searchQuery, sortBy]);

  const hasActiveFilters =
    selectedCategory !== 'all' ||
    selectedJournal !== 'all' ||
    Boolean(searchQuery.trim()) ||
    onlyHighImpact ||
    onlySaved;

  const topPicks = useMemo(() => {
    if (!isAiFeed || hasActiveFilters) return [];
    return filteredPapers.filter((p) => (p.ai_relevance || 0) >= 9).slice(0, 2);
  }, [isAiFeed, hasActiveFilters, filteredPapers]);

  const gridPapers = useMemo(() => {
    if (topPicks.length === 0) return filteredPapers;
    const topIds = new Set(topPicks.map((tp) => tp.id));
    return filteredPapers.filter((p) => !topIds.has(p.id));
  }, [topPicks, filteredPapers]);

  const activeSecondaryCount =
    (selectedJournal !== 'all' ? 1 : 0) +
    (onlyHighImpact ? 1 : 0) +
    (onlySaved ? 1 : 0) +
    (sortBy !== 'relevance' ? 1 : 0);

  const currentWeekIdx = feedHistory.findIndex((h) => h.file === selectedFeedFile);

  const selectWeekByIndex = (idx) => {
    const entry = feedHistory[idx];
    if (!entry) return;
    setSelectedFeedFile(entry.file);
    loadAiFeed(entry.file);
  };

  const toggleSave = (id, e) => {
    if (e) e.stopPropagation();
    setSavedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem('kr_saved', JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const markRead = (id) => {
    setReadIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      try {
        localStorage.setItem('kr_read', JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const openModal = async (paper) => {
    setSelectedPaper(paper);
    setModalTab(paper.ai_summary ? 'ai' : 'abs');
    setCopiedId(null);
    markRead(paper.id);
    setAbstractText(paper.abstract || '');

    if (!paper.abstract) {
      setLoadingAbstract(true);
      const text = await fetchAbstract(paper.id);
      setAbstractText(text);
      setLoadingAbstract(false);
    }
  };

  const closeModal = () => {
    setSelectedPaper(null);
    setAbstractText('');
    setCopiedId(null);
  };

  const stepModalPaper = (delta) => {
    if (!selectedPaper) return;
    const idx = filteredPapers.findIndex((p) => p.id === selectedPaper.id);
    const next = filteredPapers[idx + delta];
    if (next) openModal(next);
  };

  useEffect(() => {
    if (!selectedPaper) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        closeModal();
      } else if (e.key === 'ArrowRight') {
        const idx = filteredPapers.findIndex((p) => p.id === selectedPaper.id);
        if (filteredPapers[idx + 1]) openModal(filteredPapers[idx + 1]);
      } else if (e.key === 'ArrowLeft') {
        const idx = filteredPapers.findIndex((p) => p.id === selectedPaper.id);
        if (filteredPapers[idx - 1]) openModal(filteredPapers[idx - 1]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPaper, filteredPapers]);

  const handleCopyCitation = (paper) => {
    const citation = `${paper.title} ${paper.journal} (${paper.date}). ${paper.link}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(citation).catch(() => {});
    }
    setCopiedId(paper.id);
  };

  const handleRunLocalScript = async () => {
    setRunningLocalScript(true);
    try {
      const res = await fetch('/api/run-script', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        alert('Script executed successfully! Reloading feed...');
        await loadHistoryIndex();
        await loadAiFeed();
      } else {
        alert(`Failed to run script: ${data.error}`);
      }
    } catch (err) {
      console.error('Error contacting local server:', err);
      alert("Error contacting local server. Make sure you are running 'npm run dev'.");
    } finally {
      setRunningLocalScript(false);
    }
  };

  const selectedModalIdx = selectedPaper
    ? filteredPapers.findIndex((p) => p.id === selectedPaper.id)
    : -1;
  const abstractBlocks = parseAbstractBlocks(abstractText);

  return (
    <div className="app-container">
      <header className="ed-masthead">
        <div>
          <div className="ed-eyebrow">
            {isAiFeed ? 'Weekly Knee Surgery Papers' : 'Live PubMed Search'}
          </div>
          <h1 className="ed-serif ed-h1">Knee Surgery Literature</h1>
        </div>

        <div className="masthead-actions">
          {isAiFeed && feedHistory.length > 0 && (
            <div className="week-stepper" aria-label="Week navigation">
              <button
                type="button"
                onClick={() => selectWeekByIndex(currentWeekIdx + 1)}
                disabled={currentWeekIdx < 0 || currentWeekIdx >= feedHistory.length - 1}
                aria-label="Older week"
                title="Older week"
              >
                <ChevronLeft size={16} />
              </button>
              <select
                value={selectedFeedFile}
                onChange={(e) => {
                  const file = e.target.value;
                  setSelectedFeedFile(file);
                  loadAiFeed(file);
                }}
                aria-label="Select week"
              >
                {feedHistory.map((entry) => (
                  <option key={entry.file} value={entry.file}>
                    {formatWeekLabel(entry.label)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => selectWeekByIndex(currentWeekIdx - 1)}
                disabled={currentWeekIdx <= 0}
                aria-label="Newer week"
                title="Newer week"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>

          {isLocalhost && isAiFeed && (
            <button
              type="button"
              className="dev-update-btn"
              onClick={handleRunLocalScript}
              disabled={runningLocalScript}
            >
              {runningLocalScript ? <RefreshCw className="spinner" size={14} /> : <Activity size={14} />}
              {runningLocalScript ? 'Updating...' : 'Local AI Update'}
            </button>
          )}
        </div>
      </header>

      {!loading && !error && topPicks.length > 0 && (
        <section className="top-strip-section" aria-label="Top Picks of the Week">
          <div className="section-label">
            Top Picks (≥9/10) <span className="swipe-hint">· Swipe →</span>
          </div>
          <div className="top-strip-grid">
            {topPicks.map((paper) => {
              const hasEvidence = paper.ai_evidence_level && paper.ai_evidence_level !== 'N/A';
              const bottomLine = paper.ai_clinical_implication || paper.ai_summary;
              const bottomPrefix = paper.ai_clinical_implication ? 'OR:' : 'Takeaway:';

              return (
                <article
                  key={paper.id}
                  className={`top-strip-card ${readIds.has(paper.id) ? 'is-read' : ''}`}
                  onClick={() => openModal(paper)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openModal(paper);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                >
                  <div className="top-strip-top">
                    <span className="journal-label">
                      <span className="read-dot" />
                      <JournalName name={paper.journal} />
                      {hasEvidence ? ` · ${paper.ai_evidence_level}` : ''}
                    </span>
                    <div className="top-strip-meta">
                      {paper.category && (
                        <span className={`cat-pill cat-${paper.category.id}`}>
                          {paper.category.label}
                        </span>
                      )}
                      <span className="score-badge score-high">★ {paper.ai_relevance}/10</span>
                    </div>
                  </div>
                  <h3 className="ed-serif top-strip-title paper-title-link clamp-2">
                    {paper.title}
                  </h3>
                  {bottomLine && (
                    <div className="top-strip-or clamp-1">
                      <strong>{bottomPrefix}</strong> {bottomLine}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className="ed-toolbar" aria-label="Filter papers">
        <div className="chip-rail" role="tablist" aria-label="Topics">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={selectedCategory === cat.id}
              className={`ed-chip ${selectedCategory === cat.id ? 'active' : ''}`}
              onClick={() => setSelectedCategory(cat.id)}
            >
              {cat.label}
              <span className="chip-count">{categoryCounts[cat.id] || 0}</span>
            </button>
          ))}
        </div>

        <div className="search-row">
          <div className="search-wrap">
            <Search size={15} className="search-icon" />
            <input
              type="text"
              className="ed-input"
              placeholder="Search title, author, clinical finding..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search papers"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`filter-toggle-btn ${activeSecondaryCount > 0 ? 'has-active' : ''}`}
            onClick={() => setMobileFiltersOpen((v) => !v)}
            aria-expanded={mobileFiltersOpen}
          >
            <SlidersHorizontal size={14} />
            Filters{activeSecondaryCount > 0 ? ` (${activeSecondaryCount})` : ''}
          </button>

          <div className={`secondary-filters ${mobileFiltersOpen ? 'is-open' : ''}`}>
            <select
              className="ed-select select-full"
              value={selectedJournal}
              onChange={(e) => setSelectedJournal(e.target.value)}
              aria-label="Filter by journal"
            >
              <option value="all">All Journals</option>
              {journals.map((j) => (
                <option key={j} value={j}>
                  {j}
                </option>
              ))}
            </select>

            <select
              className="ed-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort papers"
            >
              <option value="relevance">Sort: Relevance</option>
              <option value="date">Sort: Newest</option>
            </select>

            <button
              type="button"
              className={`ed-chip ${onlyHighImpact ? 'active' : ''}`}
              onClick={() => setOnlyHighImpact((v) => !v)}
            >
              ★ ≥8
            </button>

            <button
              type="button"
              className={`ed-chip ${onlySaved ? 'active' : ''}`}
              onClick={() => setOnlySaved((v) => !v)}
            >
              Saved ({savedIds.size})
            </button>
          </div>
        </div>
      </section>

      {loading && (
        <div className="skeleton-grid" aria-busy="true" aria-label="Loading papers">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="skeleton-card" />
          ))}
        </div>
      )}

      {error && (
        <div className="empty-state">
          <h2>Unable to load papers</h2>
          <p>{error}</p>
        </div>
      )}

      {!loading && !error && filteredPapers.length === 0 && (
        <div className="empty-state">
          <CalendarIcon size={36} opacity={0.4} />
          <h2>No papers match your filters</h2>
          <p>Try clearing the search or switching category.</p>
          {hasActiveFilters && (
            <button
              type="button"
              className="ed-chip active"
              onClick={() => {
                setSelectedCategory('all');
                setSelectedJournal('all');
                setSearchQuery('');
                setOnlyHighImpact(false);
                setOnlySaved(false);
              }}
            >
              Reset all filters
            </button>
          )}
        </div>
      )}

      {!loading && !error && gridPapers.length > 0 && (
        <div className="papers-grid">
            {gridPapers.map((paper) => {
              const hasEvidence = paper.ai_evidence_level && paper.ai_evidence_level !== 'N/A';
              const hasStudyType =
                paper.ai_study_type &&
                !['Unknown', 'Unknown Study Type'].includes(paper.ai_study_type);
              const studyMeta = [
                hasEvidence ? paper.ai_evidence_level : null,
                hasStudyType ? paper.ai_study_type : null,
              ]
                .filter(Boolean)
                .join(' · ');

              return (
                <article
                  key={paper.id}
                  className={`ed-card ${readIds.has(paper.id) ? 'is-read' : ''}`}
                  onClick={() => openModal(paper)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openModal(paper);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                >
                  <div className="ed-card-top">
                    <span className="journal-label">
                      <span className="read-dot" />
                      <JournalName name={paper.journal} />
                    </span>
                    <div className="ed-card-actions">
                      {typeof paper.ai_relevance === 'number' && (
                        <span className={`score-badge ${getScoreClass(paper.ai_relevance)}`}>
                          {paper.ai_relevance}/10
                        </span>
                      )}
                      <button
                        type="button"
                        className={`icon-btn ${savedIds.has(paper.id) ? 'saved' : ''}`}
                        onClick={(e) => toggleSave(paper.id, e)}
                        aria-label={savedIds.has(paper.id) ? 'Remove bookmark' : 'Bookmark paper'}
                        title={savedIds.has(paper.id) ? 'Saved' : 'Save paper'}
                      >
                        <Star size={14} fill={savedIds.has(paper.id) ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  </div>

                  <h3 className="ed-serif ed-card-title paper-title-link clamp-2">
                    {paper.title}
                  </h3>
                  {studyMeta && <div className="study-meta">{studyMeta}</div>}

                  {paper.ai_summary && (
                    <p className="card-summary clamp-2">{paper.ai_summary}</p>
                  )}

                  <div className="ed-card-footer">
                    <span className="card-date">
                      <CalendarIcon size={13} />
                      {paper.date}
                    </span>
                    <div className="card-footer-right">
                      {paper.category && (
                        <span className={`cat-pill cat-${paper.category.id}`}>
                          {paper.category.label}
                        </span>
                      )}
                      <span className="review-cue">Review →</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
      )}

      {selectedPaper && (
        <div
          className="modal-backdrop"
          onClick={closeModal}
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-paper-title"
        >
          <div className="floating-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-header-top">
                <div className="modal-header-meta">
                  <span className="journal-label">
                    <JournalName name={selectedPaper.journal} /> · {selectedPaper.date}
                  </span>
                  {selectedPaper.category && (
                    <span className={`cat-pill cat-${selectedPaper.category.id}`}>
                      {selectedPaper.category.label}
                    </span>
                  )}
                </div>

                <div className="modal-nav-group">
                  {selectedModalIdx >= 0 && (
                    <span className="modal-counter">
                      {selectedModalIdx + 1}/{filteredPapers.length}
                    </span>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => stepModalPaper(-1)}
                    disabled={selectedModalIdx <= 0}
                    aria-label="Previous paper"
                    title="Previous paper (←)"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => stepModalPaper(1)}
                    disabled={selectedModalIdx < 0 || selectedModalIdx >= filteredPapers.length - 1}
                    aria-label="Next paper"
                    title="Next paper (→)"
                  >
                    <ChevronRight size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={closeModal}
                    aria-label="Close modal"
                    title="Close (Esc)"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <h2 id="modal-paper-title" className="ed-serif modal-title-text">
                {selectedPaper.title}
              </h2>
              <div className="modal-authors clamp-1">{selectedPaper.authors}</div>

              <div className="modal-study-row">
                <span className="modal-study-text">
                  {[
                    selectedPaper.ai_evidence_level && selectedPaper.ai_evidence_level !== 'N/A'
                      ? selectedPaper.ai_evidence_level
                      : null,
                    selectedPaper.ai_study_type,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {typeof selectedPaper.ai_relevance === 'number' && (
                  <span className={`score-badge ${getScoreClass(selectedPaper.ai_relevance)}`}>
                    Relevance: {selectedPaper.ai_relevance}/10
                  </span>
                )}
              </div>
            </div>

            <div className="modal-tabs" role="tablist">
              {selectedPaper.ai_summary && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={modalTab === 'ai'}
                  className={`modal-tab ${modalTab === 'ai' ? 'active' : ''}`}
                  onClick={() => setModalTab('ai')}
                >
                  AI Clinical Review
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={modalTab === 'abs'}
                className={`modal-tab ${modalTab === 'abs' ? 'active' : ''}`}
                onClick={() => setModalTab('abs')}
              >
                PubMed Abstract
              </button>
            </div>

            <div className="modal-body">
              {modalTab === 'ai' && selectedPaper.ai_summary ? (
                <>
                  {selectedPaper.ai_clinical_implication && (
                    <div className="implication-callout">
                      <div className="block-kicker">Clinical Implication (OR / Clinic)</div>
                      <p className="implication-text">{selectedPaper.ai_clinical_implication}</p>
                    </div>
                  )}

                  <div>
                    <div className="block-kicker">Study Summary</div>
                    <p className="summary-text">{selectedPaper.ai_summary}</p>
                  </div>

                  {Array.isArray(selectedPaper.ai_key_findings) &&
                    selectedPaper.ai_key_findings.length > 0 && (
                      <div>
                        <div className="block-kicker">Key Quantitative Findings</div>
                        <ul className="findings-list">
                          {selectedPaper.ai_key_findings.map((finding, idx) => (
                            <li key={idx}>{finding}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {selectedPaper.ai_limitations && (
                    <div className="caveat-box">
                      <strong>Methodological Caveat:</strong> {selectedPaper.ai_limitations}
                    </div>
                  )}
                </>
              ) : loadingAbstract ? (
                <div className="empty-state" style={{ border: 'none' }}>
                  <RefreshCw className="spinner" size={24} />
                  <p>Loading abstract from PubMed...</p>
                </div>
              ) : abstractBlocks.length > 0 ? (
                <div className="abstract-blocks">
                  {abstractBlocks.map((block, idx) => (
                    <div key={idx}>
                      {block.heading && (
                        <span className="abstract-heading">{block.heading}: </span>
                      )}
                      <span>{block.body}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="summary-text">Abstract not available.</p>
              )}
            </div>

            <div className="modal-footer">
              <div className="modal-footer-actions">
                <button
                  type="button"
                  className={`ed-chip ${savedIds.has(selectedPaper.id) ? 'active' : ''}`}
                  onClick={() => toggleSave(selectedPaper.id)}
                >
                  <Star size={13} fill={savedIds.has(selectedPaper.id) ? 'currentColor' : 'none'} />
                  {savedIds.has(selectedPaper.id) ? 'Saved' : 'Save'}
                </button>
                <button
                  type="button"
                  className="ed-chip"
                  onClick={() => handleCopyCitation(selectedPaper)}
                >
                  {copiedId === selectedPaper.id ? <Check size={13} /> : <Copy size={13} />}
                  {copiedId === selectedPaper.id ? 'Copied' : 'Copy Citation'}
                </button>
              </div>
              <a
                href={selectedPaper.link}
                target="_blank"
                rel="noopener noreferrer"
                className="pubmed-btn"
              >
                <ExternalLink size={14} />
                View on PubMed
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
