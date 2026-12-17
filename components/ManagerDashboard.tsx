import React, { useState, useEffect, useMemo } from 'react';
import { MapContainer, TileLayer, Marker, Popup, LayersControl, LayerGroup, useMap, useMapEvents } from 'react-leaflet';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Sample, ResistanceCategory, SensitivityTest, PesticideTreatment, ApplicationMethod, Region } from '../types';
import { RESISTANCE_COLORS, ARCGIS_API_KEY } from '../constants';
import { X, MapPin, Search, Database, AlertCircle, ChevronLeft, ShieldCheck, Trash2, List, Edit2, Save, Plus, SprayCan, ShieldAlert, Sprout } from 'lucide-react';
import { useBioshield } from '../context/BioshieldContext';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../utils/dateFormatter';
import { DisclaimerHomeCard } from './DisclaimerHomeCard';
import { DISCLAIMER_LEGEND_CLARIFICATION } from '../utils/disclaimerCatalog';
import { FracBadge } from './FracBadge';
import { FracSourceFootnote } from './FracSourceFootnote';

interface ManagerDashboardProps {
  samples: Sample[];
  results: Record<string, SensitivityTest[]>;
}

// Function to create custom colored icons
const createCustomIcon = (color: string, isSelected: boolean, count: number = 1) => {
  const size = isSelected ? 32 : (count > 1 ? 28 : 16); // Larger for clusters

  return L.divIcon({
    className: 'custom-icon',
    html: `
      <div style="
        background-color: ${color};
        width: ${size}px;
        height: ${size}px;
        border-radius: 50%;
        border: ${count > 1 ? '3px' : '2px'} solid white;
        box-shadow: 0 4px 6px rgba(0,0,0,0.1);
        transition: all 0.3s ease;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: sans-serif;
        font-weight: bold;
        color: white;
        font-size: 12px;
        ${isSelected ? 'transform: scale(1.1); box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.2);' : ''}
      ">
        ${count > 1 ? count : ''}
      </div>
    `,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -10]
  });
};

// Helper to determine the "worst" resistance categorization from a list of tests
const getWorstResistance = (tests: SensitivityTest[] | undefined): ResistanceCategory | undefined => {
  if (!tests || tests.length === 0) return undefined;

  // Only evaluate published tests
  const publishedTests = tests.filter(t => t.published === true);
  if (publishedTests.length === 0) return undefined;

  const priority = [
    ResistanceCategory.R,
    ResistanceCategory.T,
    ResistanceCategory.RS,
    ResistanceCategory.S,
    ResistanceCategory.HS
  ];

  for (const cat of priority) {
    if (publishedTests.some(t => t.category === cat)) return cat;
  }
  return publishedTests[0].category; // Default fallback
};


// --- Custom Clustering Logic ---

interface ClusterGroup {
  id: string; // Unique ID for the cluster (e.g., id of first sample)
  lat: number;
  lng: number;
  samples: Sample[];
}

const ClusterLayer: React.FC<{
  samples: Sample[];
  results: Record<string, SensitivityTest[]>;
  selectedSample: Sample | null;
  setSelectedSample: (s: Sample | null) => void;
  deleteSample: (id: string) => void;
  isAdmin: boolean;
  onSelectSampleDetail: (s: Sample) => void;
  navigate: any; // Just for types
}> = ({ samples, results, selectedSample, setSelectedSample, deleteSample, isAdmin, navigate }) => {
  const map = useMap();
  const [clusters, setClusters] = useState<ClusterGroup[]>([]);
  const [zoom, setZoom] = useState(map.getZoom());

  // Update zoom state on map events
  useMapEvents({
    zoomend: () => {
      setZoom(map.getZoom());
    },
  });

  useEffect(() => {
    // Greedy Clustering Algorithm
    // We group points that are within 'threshold' pixels of each other.
    const threshold = 40; // pixels
    const tempClusters: ClusterGroup[] = [];
    const processed = new Set<string>();

    // Sort by latitude to have some deterministic order, though not strictly required for greedy
    // Sorting helps slightly with stability
    const sortedSamples = [...samples].sort((a, b) => b.coordinates.lat - a.coordinates.lat);

    sortedSamples.forEach(sample => {
      if (processed.has(sample.id)) return;

      const samplePoint = map.latLngToLayerPoint([sample.coordinates.lat, sample.coordinates.lng]);

      // Find an existing cluster to add to
      let foundCluster = false;

      for (const cluster of tempClusters) {
        // We use the cluster's static position (lat/lng of its seed) to check distance
        // This is simple greedy clustering. 
        // Note: Projecting the cluster lat/lng every time.
        const clusterPoint = map.latLngToLayerPoint([cluster.lat, cluster.lng]);
        const dist = samplePoint.distanceTo(clusterPoint);

        if (dist < threshold) {
          cluster.samples.push(sample);
          processed.add(sample.id);
          foundCluster = true;
          break;
        }
      }

      if (!foundCluster) {
        // Create new cluster
        tempClusters.push({
          id: sample.id,
          lat: sample.coordinates.lat,
          lng: sample.coordinates.lng,
          samples: [sample]
        });
        processed.add(sample.id);
      }
    });

    setClusters(tempClusters);

  }, [samples, zoom, map]); // Re-run when samples, zoom, or map instance/size changes

  return (
    <>
      {clusters.map((group) => {
        const count = group.samples.length;
        const primarySample = group.samples[0]; // Leader sample

        // Color logic
        const allTestsForGroup = group.samples.flatMap(s => results[s.id] || []);
        const worstResInGroup = getWorstResistance(allTestsForGroup);

        const color = worstResInGroup ? RESISTANCE_COLORS[worstResInGroup] : '#94a3b8';
        const isSelected = group.samples.some(s => s.id === selectedSample?.id);

        return (
          <Marker
            key={`cluster-${group.id}-${zoom}`} // Re-mount marker on zoom to ensure position updates if we wanted centroid logic (though here we use seed pos)
            position={[group.lat, group.lng]}
            icon={createCustomIcon(color, isSelected, count)}
          >
            <Popup className="font-sans" minWidth={200}>
              {count === 1 ? (
                <div onClick={() => setSelectedSample(primarySample)} className="cursor-pointer">
                  <div className="font-bold text-slate-800">{primarySample.internalId}</div>
                  <div className="text-xs text-slate-500">{primarySample.region}</div>
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto">
                  <div className="text-xs font-bold text-slate-400 mb-2 border-b pb-1">
                    {count} דגימות במיקום זה
                  </div>
                  {group.samples.map(s => (
                    <div
                      key={s.id}
                      className="p-2 hover:bg-slate-50 cursor-pointer rounded flex justify-between items-center border-b border-slate-50 last:border-0"
                      onClick={() => {
                        setSelectedSample(s);
                        // Optionally close popup? But user might want to browse.
                      }}
                    >
                      <span className={`font-bold text-sm ${selectedSample?.id === s.id ? 'text-blue-600' : 'text-slate-700'}`}>
                        {s.internalId}
                      </span>
                      <div className="w-2 h-2 rounded-full" style={{
                        backgroundColor: results[s.id] && results[s.id].filter(t => t.published).length > 0
                          ? RESISTANCE_COLORS[getWorstResistance(results[s.id]) || 'S']
                          : '#e2e8f0'
                      }} />
                    </div>
                  ))}
                </div>
              )}
            </Popup>
          </Marker>
        );
      })}
    </>
  );
};


export const ManagerDashboard: React.FC<ManagerDashboardProps> = ({ samples, results }) => {
  const navigate = useNavigate();
  const { samples: privateAuthorizedSamples, selectSample, deleteSample, updateSample } = useBioshield();
  const { isSystemAdmin, canManageSample, canViewSampleInList } = useAuth();
  const [selectedSample, setSelectedSample] = useState<Sample | null>(null);

  const authorizedPrivateById = useMemo(
    () => new Map(privateAuthorizedSamples.map((s) => [s.id, s])),
    [privateAuthorizedSamples]
  );

  // Enrich only the currently selected map card with authorized private details (if the signed-in user has authorization for that sample)
  const effectiveSelectedSample = useMemo(() => {
    if (!selectedSample) return null;
    const authDoc = authorizedPrivateById.get(selectedSample.id);
    return authDoc ? { ...selectedSample, ...authDoc } : selectedSample;
  }, [selectedSample, authorizedPrivateById]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterPathogen, setFilterPathogen] = useState('ALL');

  // Edit Mode State
  const [isEditing, setIsEditing] = useState(false);
  const [editFormData, setEditFormData] = useState<Partial<Sample>>({});

  // Pesticide Form State
  const [newPesticide, setNewPesticide] = useState<Partial<PesticideTreatment>>({
    material: '',
    dosage: '',
    method: ApplicationMethod.SPRAYING,
    date: new Date().toISOString().split('T')[0]
  });

  // Exclude archived and destroyed samples from system counts and public map
  const nonArchivedSamples = useMemo(
    () => samples.filter(s => !s.isArchived && s.labStatus !== 'נהרסה'),
    [samples]
  );

  const filteredSamples = nonArchivedSamples.filter(s => {
    if (s.labStatus === 'נהרסה') return false;
    const matchesSearch = s.internalId.toLowerCase().includes(searchTerm.toLowerCase()) ||
      s.region.includes(searchTerm);
    const matchesPathogen = filterPathogen === 'ALL' || s.pathogen === filterPathogen;
    return matchesSearch && matchesPathogen;
  });

  const totalResistant = nonArchivedSamples.filter(s => {
    if (s.labStatus === 'נהרסה') return false;
    const tests = results[s.id];
    return getWorstResistance(tests) === ResistanceCategory.R;
  }).length;

  const resistanceRate = nonArchivedSamples.length > 0 ? ((totalResistant / nonArchivedSamples.length) * 100).toFixed(1) : "0";

  // Close floating sample card if the selected sample was archived
  useEffect(() => {
    if (selectedSample && !nonArchivedSamples.some(s => s.id === selectedSample.id)) {
      setSelectedSample(null);
    }
  }, [nonArchivedSamples, selectedSample?.id]);

  // Reset edit state when sample selection changes
  useEffect(() => {
    setIsEditing(false);
    setEditFormData({});
  }, [selectedSample?.id]);

  const handleStartEdit = () => {
    if (effectiveSelectedSample) {
      setEditFormData({ ...effectiveSelectedSample });
      setIsEditing(true);
    }
  };

  const handleSaveEdit = async () => {
    if (effectiveSelectedSample && updateSample) {
      try {
        await updateSample(effectiveSelectedSample.id, editFormData);
        // Update local selectedSample to match new data so UI reflects changes immediately
        setSelectedSample({ ...effectiveSelectedSample, ...editFormData } as Sample);
        setIsEditing(false);
        alert('עודכן בהצלחה');
      } catch (e) {
        alert('שגיאה בעדכון: ' + e);
      }
    }
  };

  const handleAddPesticide = async () => {
    if (!effectiveSelectedSample || !updateSample) return;
    if (!newPesticide.material || !newPesticide.dosage) {
      alert('חובה למלא שם חומר ומינון');
      return;
    }

    const treatment: PesticideTreatment = {
      id: Date.now().toString(),
      material: newPesticide.material,
      dosage: newPesticide.dosage,
      method: newPesticide.method || ApplicationMethod.SPRAYING,
      date: newPesticide.date || new Date().toISOString()
    };

    const updatedHistory = [...(effectiveSelectedSample.pesticideHistory || []), treatment];

    try {
      await updateSample(effectiveSelectedSample.id, { pesticideHistory: updatedHistory });
      // Update local state
      setSelectedSample({ ...effectiveSelectedSample, pesticideHistory: updatedHistory });
      // Reset form
      setNewPesticide({
        material: '',
        dosage: '',
        method: ApplicationMethod.SPRAYING,
        date: new Date().toISOString().split('T')[0]
      });
    } catch (e) {
      alert('שגיאה בהוספת טיפול: ' + e);
    }
  };

  const handleDeletePesticide = async (treatmentId: string) => {
    if (!effectiveSelectedSample || !updateSample) return;
    if (!window.confirm('האם למחוק טיפול זה?')) return;

    const updatedHistory = effectiveSelectedSample.pesticideHistory?.filter(t => t.id !== treatmentId) || [];
    try {
      await updateSample(effectiveSelectedSample.id, { pesticideHistory: updatedHistory });
      setSelectedSample({ ...effectiveSelectedSample, pesticideHistory: updatedHistory });
    } catch (e) {
      alert('שגיאה במחיקת טיפול: ' + e);
    }
  };

  return (
    <div className="space-y-8 animate-fade-in" dir="rtl">
      {/* ... Header ... */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-800">מרכז בקרה ארצי</h2>
          <p className="text-slate-500 text-sm">ניטור עמידות לפונגצידים - ON-LAB-IL</p>
        </div>
        <div className="flex items-center gap-3">
          {isSystemAdmin && (
            <div className="px-4 py-2 bg-red-100 text-red-700 border border-red-200 rounded-xl text-xs font-bold flex items-center shadow-sm">
              <ShieldCheck className="w-4 h-4 ml-2" />
              ממשק ניהול מערכת
            </div>
          )}
          <div className="px-4 py-2 bg-blue-50 text-blue-700 rounded-xl text-xs font-bold flex items-center">
            <div className="w-2 h-2 bg-blue-600 rounded-full ml-2 animate-pulse"></div>
            מחובר למערכת הניטור
          </div>
          {isSystemAdmin && (
            <button
              onClick={() => navigate('/admin/logs')}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold flex items-center shadow-sm transition-colors"
              title="צפה בלוג פעילות"
            >
              <ShieldAlert className="w-4 h-4 ml-2" />
              יומן פעילות
            </button>
          )}
        </div>
      </div>



      {/* ... Stats ... */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <StatsCard
          label="סה״כ דגימות במערכת"
          value={nonArchivedSamples.length}
          icon={<Database className="w-5 h-5 text-blue-600" />}
        />
        <StatsCard
          label="דגימות עם עמידות"
          value={totalResistant}
          icon={<AlertCircle className="w-5 h-5 text-red-500" />}
          subValue={`${resistanceRate}% מכלל הדגימות`}
        />
        <StatsCard
          label="אזורי פעילות"
          value={Array.from(new Set(nonArchivedSamples.map(s => s.region))).length}
          icon={<MapPin className="w-5 h-5 text-green-600" />}
        />
      </div>

      {/* Horizontal Full-Width Disclaimer Card (Sections 2 & 3) */}
      <DisclaimerHomeCard />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Map Container */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-[32px] overflow-hidden shadow-sm h-[50vh] md:h-[700px] relative z-0 flex flex-col">
          <div className="p-4 md:absolute md:top-6 md:right-6 md:z-[1000] w-full md:w-72 bg-white md:bg-transparent border-b md:border-none border-slate-100 flex flex-col gap-2">

            <select
              value={filterPathogen}
              onChange={(e) => setFilterPathogen(e.target.value)}
              className="w-full bg-white/90 backdrop-blur-sm border border-slate-200 rounded-xl py-2 px-4 shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition-all font-sans text-sm"
            >
              <option value="ALL">כל הפתוגנים</option>
              {Array.from(new Set(nonArchivedSamples.map(s => s.pathogen))).map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>

            <div className="relative">
              <Search className="absolute right-3 top-3 w-4 h-4 text-slate-400" />
              <input
                type="text"
                placeholder="חיפוש לפי מזהה או אזור..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-slate-50 md:bg-white/90 md:backdrop-blur-sm border border-slate-200 rounded-xl py-2.5 pr-10 pl-4 shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition-all font-sans"
              />
            </div>
          </div>

          <MapContainer
            key={`${nonArchivedSamples.length}-${searchTerm}`}
            center={[31.4, 35.0]}
            zoom={8}
            scrollWheelZoom={true}
            className="w-full h-full z-0"
            style={{ borderRadius: '32px' }}
          >
            <LayersControl position="topleft">
              <LayersControl.BaseLayer checked name="מפה רגילה">
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="תצלום אוויר">
                <LayerGroup>
                  <TileLayer
                    attribution='Tiles &copy; Esri &mdash; &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                    url={`https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${ARCGIS_API_KEY}`}
                  />
                  <TileLayer
                    url={`https://ibasemaps-api.arcgis.com/arcgis/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}?token=${ARCGIS_API_KEY}`}
                  />
                  <TileLayer
                    url={`https://ibasemaps-api.arcgis.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}?token=${ARCGIS_API_KEY}`}
                  />
                </LayerGroup>
              </LayersControl.BaseLayer>
            </LayersControl>

            {/* Custom Clustering Logic */}
            <ClusterLayer
              samples={filteredSamples}
              results={results}
              selectedSample={effectiveSelectedSample}
              setSelectedSample={setSelectedSample}
              deleteSample={deleteSample}
              isAdmin={isSystemAdmin}
              onSelectSampleDetail={(s) => {
                const authSample = authorizedPrivateById.get(s.id);
                if (authSample && canViewSampleInList(authSample)) {
                  selectSample(s.id);
                  navigate('/sample-list');
                }
              }}
              navigate={navigate}
            />

          </MapContainer>

          {effectiveSelectedSample && (
            <div className="absolute bottom-6 right-6 left-6 md:left-auto md:w-96 bg-white p-6 rounded-3xl border border-slate-200 shadow-2xl animate-fade-in z-[1000] overflow-hidden max-h-[calc(100%-3rem)] overflow-y-auto scrollbar-thin">
              <div className="absolute top-0 right-0 left-0 h-1.5" style={{ backgroundColor: results[effectiveSelectedSample.id] && getWorstResistance(results[effectiveSelectedSample.id]) ? RESISTANCE_COLORS[getWorstResistance(results[effectiveSelectedSample.id])!] : '#cbd5e1' }}></div>
              <div className="flex justify-between items-start gap-2 mb-6">
                <div className="min-w-0 flex-1">
                  <h4 className="font-black text-xl text-slate-800 truncate">{effectiveSelectedSample.internalId}</h4>
                  <p className="text-sm font-bold text-blue-600 truncate">{effectiveSelectedSample.region}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {isSystemAdmin ? (
                    isEditing ? (
                      <>
                        <button
                          onClick={handleSaveEdit}
                          className="p-2 bg-green-50 text-green-600 hover:bg-green-100 rounded-xl transition-colors"
                          title="שמור שינויים"
                        >
                          <Save className="w-5 h-5" />
                        </button>
                        <button
                          onClick={() => { setIsEditing(false); setEditFormData({}); }}
                          className="p-2 bg-slate-50 text-slate-400 hover:bg-slate-100 rounded-xl transition-colors"
                          title="ביטול"
                        >
                          <X className="w-5 h-5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => {
                            if (window.confirm('Are you sure you want to delete this sample?')) {
                              deleteSample(effectiveSelectedSample.id);
                              setSelectedSample(null);
                            }
                          }}
                          className="flex items-center gap-2 bg-white border border-red-200 text-red-500 hover:bg-red-50 px-3 py-2 rounded-xl transition-all"
                          title="מחיקת דגימה"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>

                        {/* MOVED EDIT BUTTON HERE */}
                        <button
                          onClick={handleStartEdit}
                          className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl transition-all shadow-md active:scale-95"
                          title="עריכת פרטים"
                        >
                          <Edit2 className="w-4 h-4" />
                          <span className="text-xs font-bold">עריכה</span>
                        </button>
                      </>
                    )
                  ) : null}

                  {/* Always show close button */}
                  <div className="w-px h-8 bg-slate-200 mx-1"></div>
                  <button onClick={() => setSelectedSample(null)} className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
                    <X className="w-5 h-5 text-slate-400" />
                  </button>
                </div>
              </div>

              <div className="space-y-4 mb-8">
                {isEditing ? (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-400">אזור</label>
                      <select
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                        value={editFormData.region || ''}
                        onChange={e => setEditFormData({ ...editFormData, region: e.target.value as Region })}
                      >
                        <option value="">בחר אזור...</option>
                        {Object.values(Region).map(r => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-400">גידול</label>
                      <input
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-sm font-bold text-slate-700"
                        value={editFormData.crop || ''}
                        onChange={e => setEditFormData({ ...editFormData, crop: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-400">פתוגן</label>
                      <input
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-sm font-bold text-slate-700"
                        value={editFormData.pathogen || ''}
                        onChange={e => setEditFormData({ ...editFormData, pathogen: e.target.value as any })}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-400">תאריך</label>
                      <input
                        type="date"
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-sm font-bold text-slate-700"
                        value={editFormData.date?.split('T')[0] || ''}
                        onChange={e => setEditFormData({ ...editFormData, date: new Date(e.target.value).toISOString() })}
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <DetailRow label="סוג גידול" value={effectiveSelectedSample.crop} />
                    <DetailRow label="פתוגן מטרה" value={effectiveSelectedSample.pathogen} />
                    <DetailRow label="תאריך דגימה" value={formatDate(effectiveSelectedSample.date)} />
                    <DetailRow label="סטטוס דגימה" value={effectiveSelectedSample.labStatus || 'פעילה'} />
                  </>
                )}

                {/* Pesticide History - System Admin or Authorized Lab Manager for this sample */}
                {(isSystemAdmin || canManageSample(effectiveSelectedSample)) && (
                  <div className="pt-4 border-t border-slate-100">
                    <h5 className="font-bold text-slate-700 mb-3 flex items-center">
                      <SprayCan className="w-4 h-4 ml-2 text-green-600" />
                      היסטוריית טיפולים שתועדה
                    </h5>

                    {/* List */}
                    <div className="space-y-2 mb-4">
                      {effectiveSelectedSample.pesticideHistory && effectiveSelectedSample.pesticideHistory.length > 0 ? (
                        effectiveSelectedSample.pesticideHistory.map(ph => (
                          <div key={ph.id} className="bg-green-50/50 p-2 rounded-lg border border-green-100 flex justify-between items-center group">
                            <div>
                              <div className="font-bold text-slate-700 text-sm flex flex-wrap items-center gap-1.5">
                                <span dir="auto">{ph.material}</span>
                                <FracBadge material={ph.material} size="xs" />
                              </div>
                              <div className="text-xs text-slate-500">
                                {formatDate(ph.date)} • {ph.dosage}
                              </div>
                            </div>
                            {isEditing && (
                              <button
                                onClick={() => handleDeletePesticide(ph.id)}
                                className="opacity-0 group-hover:opacity-100 p-1 text-red-400 hover:text-red-600 transition-all"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        ))
                      ) : (
                        <div className="text-xs text-slate-400 italic">לא תועדו טיפולים</div>
                      )}
                    </div>

                    {/* Add Form (Only visible in Edit Mode) */}
                    {isEditing && (
                      <div className="bg-slate-50 p-3 rounded-xl border border-dashed border-slate-300">
                        <div className="text-xs font-bold text-slate-500 mb-2">הוספת טיפול חדש:</div>
                        <div className="grid grid-cols-2 gap-2 mb-2">
                          <input
                            placeholder="שם חומר"
                            className="text-xs p-1 rounded border border-slate-200"
                            value={newPesticide.material}
                            onChange={e => setNewPesticide({ ...newPesticide, material: e.target.value })}
                          />
                          <input
                            placeholder="מינון"
                            className="text-xs p-1 rounded border border-slate-200"
                            value={newPesticide.dosage}
                            onChange={e => setNewPesticide({ ...newPesticide, dosage: e.target.value })}
                          />
                        </div>
                        <button
                          onClick={handleAddPesticide}
                          className="w-full bg-green-600 hover:bg-green-700 text-white text-xs font-bold py-1.5 rounded-lg flex items-center justify-center transition-colors shadow-sm"
                        >
                          <Plus className="w-3 h-3 ml-1" />
                          הוסף טיפול
                        </button>
                      </div>
                    )}
                  </div>
                )}


                <div className="pt-4 border-t border-slate-100">
                  <span className="text-sm font-bold text-slate-500 block mb-2">תוצאות בדיקה:</span>
                  <div className="space-y-2">
                    {results[effectiveSelectedSample.id] && results[effectiveSelectedSample.id].filter(t => t.published).length > 0 ? (
                      <>
                        {results[effectiveSelectedSample.id].filter(t => t.published).map((test, idx) => (
                          <div key={idx} className="bg-slate-50 p-3 rounded-xl border border-slate-100 flex flex-col gap-2">
                            <div className="flex justify-between items-start gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span dir="auto" className="font-black text-slate-700">{test.material}</span>
                                  <FracBadge material={test.material} size="xs" />
                                  <span dir="ltr" className="text-xs font-bold text-slate-400">({test.dosage} {test.unit || 'PPM'})</span>
                                </div>
                              </div>
                              <span className="px-3 py-0.5 rounded-full text-xs font-black shrink-0"
                                style={{
                                  backgroundColor: `${RESISTANCE_COLORS[test.category]}20`,
                                  color: RESISTANCE_COLORS[test.category],
                                  border: `1px solid ${RESISTANCE_COLORS[test.category]}30`
                                }}>
                                {test.category}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 pt-2 border-t border-slate-200/50">
                              <span className="text-[10px] bg-white px-2 py-0.5 rounded border text-slate-500 font-medium">
                                {formatDate(test.date || Date.now())}
                              </span>
                              {test.user && (
                                <span className="text-[10px] text-slate-400 flex-1 truncate">
                                  ע״י {test.user}
                                </span>
                              )}
                            </div>
                            {test.notes && (
                              <p className="text-[10px] text-slate-500 italic bg-white p-1.5 rounded border border-slate-100">
                                "{test.notes}"
                              </p>
                            )}
                          </div>
                        ))}
                        <FracSourceFootnote className="pt-2.5 border-t border-slate-100" />
                      </>
                    ) : (
                      <span className="text-slate-400 text-sm">טרם הוזנו תוצאות</span>
                    )}
                  </div>
                </div>

              </div>

              {authorizedPrivateById.has(effectiveSelectedSample.id) && (
                <button
                  onClick={() => {
                    selectSample(effectiveSelectedSample.id);
                    navigate('/sample-list');
                  }}
                  className="w-full bg-slate-50 hover:bg-blue-50 text-slate-600 hover:text-blue-600 font-bold py-3 px-4 rounded-xl transition-all flex items-center justify-center text-sm border border-slate-100">
                  צפייה בדו״ח מפורט
                  <ChevronLeft className="mr-2 w-4 h-4" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Legend / Info Sidebar */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-white border border-slate-200 rounded-[32px] p-8 shadow-sm">
            <h3 className="font-extrabold text-lg text-slate-800 mb-6 flex items-center">
              <div className="w-1.5 h-6 bg-blue-600 rounded-full ml-3"></div>
              מקרא רמות עמידות
            </h3>
            <div className="space-y-4">
              {Object.entries(RESISTANCE_COLORS).map(([cat, color]) => (
                <div key={cat} className="flex items-center group cursor-default">
                  <div className="w-4 h-4 rounded-full ml-4 shadow-sm transition-transform group-hover:scale-125" style={{ backgroundColor: color }} />
                  <div className="flex flex-col">
                    <span className="text-slate-700 font-bold text-sm leading-none">{cat}</span>
                  </div>
                </div>
              ))}
              <div className="flex items-center pt-4 border-t border-slate-50">
                <div className="w-4 h-4 rounded-full ml-4 bg-slate-400" />
                <span className="text-slate-600 font-bold text-sm">בתהליך בדיקה</span>
              </div>
            </div>
            <p
              className="mt-5 pt-4 border-t border-slate-100 text-xs text-slate-500 leading-relaxed"
              data-testid="legend-disclaimer-note"
            >
              {DISCLAIMER_LEGEND_CLARIFICATION}
            </p>
          </div>

          <div className="bg-gradient-to-br from-blue-600 to-indigo-700 rounded-[32px] p-8 text-white shadow-lg shadow-blue-100 relative overflow-hidden group">
            <div className="absolute -right-10 -bottom-10 w-40 h-40 bg-white/10 rounded-full blur-3xl group-hover:scale-125 transition-transform duration-700"></div>
            <h3 className="font-black text-xl mb-4 relative z-10">הנחיות</h3>
            <p className="text-sm text-blue-50 leading-relaxed mb-6 relative z-10 opacity-90">
              לצפייה בנהלי דגימה ומדריכי התחברות לממשקי המעבדה.
            </p>
            <button
              onClick={() => navigate('/guidelines')}
              className="bg-white/20 hover:bg-white/30 text-white font-bold py-3 px-6 rounded-2xl w-full transition-all text-sm backdrop-blur-md border border-white/20 relative z-10">
              מרכז הידע וההנחיות
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const StatsCard = ({ label, value, icon, subValue }: any) => (
  <div className="bg-white border border-slate-200 rounded-[32px] p-8 shadow-sm flex justify-between items-center group hover:border-blue-200 transition-all">
    <div>
      <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">{label}</p>
      <div className="flex items-baseline gap-2">
        <h3 className="text-4xl font-black text-slate-800">{value}</h3>
        {subValue && <p className="text-[11px] font-bold text-blue-500">{subValue}</p>}
      </div>
    </div>
    <div className="p-4 bg-slate-50 group-hover:bg-blue-50 rounded-2xl transition-colors">
      {icon}
    </div>
  </div>
);

const DetailRow = ({ label, value }: { label: string, value: string }) => (
  <div className="flex justify-between items-center text-sm">
    <span className="text-slate-500 font-medium">{label}:</span>
    <span className="text-slate-800 font-extrabold">{value}</span>
  </div>
);
