import type { IQXOEvent } from "./types";

export type EventCategory =
  | "health"
  | "work"
  | "travel"
  | "documents"
  | "education"
  | "urgent"
  | "personal"
  | "other";

export interface CategoryDetails {
  category: EventCategory;
  label: string;
  emoji: string;
  color: string;
  bg: string;
  border: string;
}

type ActiveCategory = Exclude<EventCategory, "other">;
type DomainCategory = Exclude<ActiveCategory, "urgent">;

interface WeightedRule {
  regex: RegExp;
  weight: number;
}

// Priority order used ONLY to break exact score ties
const CATEGORY_TIE_BREAK_ORDER: ActiveCategory[] = [
  "health",
  "travel",
  "documents",
  "education",
  "work",
  "urgent",
  "personal",
];

const DOMAIN_CATEGORIES: DomainCategory[] = [
  "health",
  "work",
  "travel",
  "documents",
  "education",
  "personal",
];

// Arabic words where adding "ال" forms an unrelated common word/name (e.g. إلهام -> الهام)
const NO_AL_PREFIX_ARABIC = new Set(["هام", "حرج"]);

// Unambiguous airline IATA flight codes (e.g. EK924, EK 924, AF1680, QR1303, LH 401)
const FLIGHT_CODE_REGEX =
  /(?:^|[^\p{L}\p{N}])(?:(?:EK|QR|TK|LH|KL|EY|RJ|FZ|WY|KU|GF|SV|AF)\s?\d{3,4}|(?:U2|VY|W6|G9)\d{3,4}|MS\s?(?!365\b)\d{3,4})(?:[^\p{L}\p{N}]|$)/u;

// Doctor title prefix for Arabic (e.g. "د. أحمد", "د/ سارة", "أ.د. خالد")
const AR_DOCTOR_PREFIX_REGEX = /(?:^|[^\p{L}\p{N}])(?:أ\.?\s*د|ا\.?\s*د|د)\s*[./]\s*[\u0600-\u06FF]/u;

// Medical dosage unit (e.g. "500mg", "20 ml", "500 مجم")
const MEDICAL_DOSAGE_REGEX = /(?:^|[^\p{L}\p{N}])\d+(?:[.,]\d+)?\s*(?:mg|mcg|ml|iu|مجم|ملجم)(?:[^\p{L}\p{N}]|$)/iu;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalizes text across Arabic, French, and English:
 * - Recomposes Unicode (NFC) before Arabic mapping, then strips Latin accents only on non-Arabic runs
 *   so Arabic أ/إ/آ/ؤ/ئ are never accidentally decomposed into separated hamza marks
 * - Expands French ligatures (œ -> oe, æ -> ae) and normalizes curly apostrophes
 * - Strips zero-width/directional marks, Arabic diacritics (tashkeel), and tatweel
 * - Normalizes Arabic letter variants: (أ, إ, آ, ٱ -> ا), (ة -> ه), (ى -> ي)
 * - Normalizes hyphens/dashes to spaces and collapses all whitespace
 */
export function normalizeCategoryText(text: string): string {
  if (!text) return "";
  let s = text.normalize("NFC").toLowerCase();
  s = s.replace(/[^\u0600-\u06FF]+/g, (chunk) =>
    chunk.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  );
  s = s.replace(/œ/g, "oe").replace(/æ/g, "ae");
  s = s.replace(/[’‘ʼ`´]/g, "'");
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "");
  s = s.replace(/[\u064B-\u0652\u0670\u0640]/g, "");
  s = s.replace(/[إأآٱ]/g, "ا");
  s = s.replace(/ة/g, "ه");
  s = s.replace(/ى/g, "ي");
  s = s.replace(/[-–—]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Builds a Unicode-aware boundary-protected regex for a single word or multi-word phrase.
 * For Arabic tokens (>= 3 chars), supports common definite article and proclitic prefixes
 * (ال، وال، بال، كال، فال، لل، و، ب، ل) so "الطبيب", "للطبيب", "والشغل", "للمرور" match cleanly.
 */
function buildKeywordRegex(keyword: string): RegExp | null {
  const normKw = normalizeCategoryText(keyword);
  if (!normKw) return null;

  const tokens = normKw.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;

  const tokenPatterns = tokens.map((token) => {
    const hasArabic = /[\u0600-\u06FF]/.test(token);
    if (!hasArabic) {
      return escapeRegExp(token);
    }

    if (NO_AL_PREFIX_ARABIC.has(token) || token.length < 3) {
      return escapeRegExp(token);
    }

    if (token.startsWith("ال")) {
      return `(?:(?:[وفبكل])?${escapeRegExp(token)}|ل${escapeRegExp(token.slice(1))})`;
    }

    return `(?:(?:[وفبكل])?ال|لل|[وبل])?${escapeRegExp(token)}`;
  });

  const body = tokenPatterns.join("\\s+");
  return new RegExp(`(^|[^\\p{L}\\p{N}])(?:${body})([^\\p{L}\\p{N}]|$)`, "u");
}

/**
 * Reusable boundary-safe multilingual matcher for normalized text (used by category & AI insight engines).
 */
export function matchesCategoryKeyword(normText: string, keyword: string): boolean {
  if (!normText) return false;
  const regex = buildKeywordRegex(keyword);
  return regex ? regex.test(normText) : false;
}

function compileRules(
  strongPhrases: string[],
  strongWords: string[],
  moderateWords: string[] = [],
  overridePhrases: string[] = []
): WeightedRule[] {
  const rules: WeightedRule[] = [];
  const seen = new Set<string>();

  const add = (list: string[], weight: number) => {
    for (const kw of list) {
      const norm = normalizeCategoryText(kw);
      if (!norm || seen.has(norm)) continue;
      const regex = buildKeywordRegex(norm);
      if (regex) {
        seen.add(norm);
        rules.push({ regex, weight });
      }
    }
  };

  add(overridePhrases, 5);
  add(strongPhrases, 4);
  add(strongWords, 3);
  add(moderateWords, 2);

  return rules;
}

// 🏥 Health & Medical Keywords (EN / FR / AR)
const HEALTH_RULES = compileRules(
  // Strong phrases
  [
    // French
    "cabinet medical", "prise de sang", "bilan sanguin", "bilan de sante",
    "rendez vous medical", "rdv medical", "rdv medecin", "rdv docteur",
    "rdv dentiste", "rdv kine", "rdv ophtalmo", "chez le medecin",
    "chez le dentiste", "chez le kine", "chez l'ophtalmo",
    "examen medical", "suivi medical", "analyse medicale", "analyses medicales",
    "analyse de sang", "laboratoire d'analyses", "seance kine",
    "medecin traitant", "rappel vaccin", "sage femme",
    // English
    "check up", "blood test", "blood work", "bloodwork", "ct scan", "x ray",
    "emergency room", "general practitioner", "urgent care",
    "medical appointment", "doctor appointment", "dental appointment",
    "medical follow up", "doctor follow up", "annual physical",
    "physical exam", "physical therapy", "eye exam", "dental cleaning",
    "root canal", "flu shot", "lab results", "pharmacy pickup",
    // Arabic
    "متابعة طبية", "استشارة طبية", "عملية جراحية", "علاج طبيعي", "فحص دوري",
    "فحص طبي", "تحليل دم", "تحليل سكر", "معمل تحاليل", "كشف طبي", "كشف دكتور",
    "كشف عيادة", "كشف اسنان", "كشف باطنة", "كشف جلدية", "كشف عيون",
    "كشف نظر", "طبيب اسنان", "دكتور اسنان", "طبيب اطفال", "دكتور اطفال",
    "عيادة اطفال", "طبيب عيون", "دكتور عيون", "عيادة عيون", "طبيب نفسي",
    "دكتور نفسي", "علاج نفسي", "تقرير طبي", "شهادة طبية", "موعد طبي",
    "تنظيف جير", "خلع ضرس", "حشو عصب", "ضرس العقل", "رسم قلب",
    "متابعة حمل", "نساء وتوليد", "انف واذن", "مخ واعصاب", "تبرع بالدم",
    "غسيل كلوي",
  ],
  // Strong single words
  [
    // French
    "medecin", "medecins", "docteur", "docteurs", "medical", "medicale",
    "sante", "clinique", "cliniques", "hopital", "hopitaux", "dentiste", "dentistes",
    "dentaire", "medicament", "medicaments", "ordonnance", "ordonnances",
    "pharmacie", "pharmacies", "vaccin", "vaccins", "vaccination", "consultation",
    "consultations", "laboratoire", "radiologie", "radiographie", "echographie",
    "irm", "scanner", "ophtalmo", "ophtalmologue", "kine", "kinesitherapeute",
    "osteo", "osteopathe", "cardiologue", "cardio", "pediatre", "gynecologue",
    "gyneco", "dermatologue", "dermato", "psychiatre", "psychologue",
    "psychotherapie", "orthodontiste", "orthophoniste", "podologue",
    "urologue", "rhumato", "chirurgien", "chirurgie", "infirmier", "infirmiere",
    "urgences", "maladie", "doctolib", "qare", "traitement", "traitements",
    "posologie", "allergologue", "orl", "generaliste",
    // English
    "doctor", "doctors", "medical", "health", "clinic", "clinics",
    "hospital", "hospitals", "dentist", "dentists", "dental", "medicine",
    "medication", "medications", "meds", "prescription", "prescriptions", "rx",
    "therapy", "therapist", "physiotherapy", "pharmacy", "pharmacies",
    "vaccine", "vaccines", "vaccination", "checkup", "laboratory", "radiology",
    "ultrasound", "ultrasounds", "mri", "xray", "consultation", "physician",
    "physicians", "surgeon", "pediatrician", "pediatrics", "pediatric",
    "cardiology", "cardiologist", "dermatology", "dermatologist",
    "ophthalmology", "ophthalmologist", "optometrist", "orthodontist",
    "psychiatrist", "psychologist", "gynecologist", "urologist", "neurologist",
    "obgyn", "nurse", "gp", "vezeeta",
    // Arabic
    "طبيب", "طبيبة", "اطباء", "دكتور", "دكتورة", "دكاترة", "مستشفى", "مستشفيات",
    "عيادة", "عيادات", "صحة", "صحي", "صحية", "طبي", "طبية", "دواء", "ادوية",
    "علاج", "اسنان", "فحص", "فحوصات", "تحليل", "تحاليل", "مختبر", "روشتة",
    "صيدلية", "صيدليات", "لقاح", "تطعيم", "تطعيمات", "مصل", "اشعة",
    "مريض", "مريضة", "جراحة", "طوارئ", "ممرض", "ممرضة", "جلدية", "باطنة",
    "عظام", "مسالك", "رمد", "اورام", "حميات", "سونار", "رنين", "مناظير",
    "برشام", "حقنة", "فيزيتا",
  ],
  // Moderate context-sensitive words ("dr" alone matches "Dr.", "Dr.Smith", "Dr Smith" via boundary after r)
  ["dr", "lab", "patient", "soin", "soins", "كشف", "استشارة", "نفسي", "نظارة", "ضرس"],
  // Override phrases (beats other categories when matched)
  ["sick leave", "arret maladie", "conge maladie", "اجازة مرضية"]
);

// 💼 Work & Professional Keywords (EN / FR / AR)
const WORK_RULES = compileRules(
  // Strong phrases
  [
    // French
    "point d'equipe", "point hebdo", "call client", "appel client", "rdv client",
    "rdv pro", "reunion d'equipe", "reunion hebdo", "reunion client",
    "entretien d'embauche", "entretien annuel", "entretien professionnel",
    "compte rendu", "cahier des charges", "salon professionnel", "atelier pro",
    "revue de projet", "relance client", "heures sup", "pot de depart",
    // English
    "team sync", "one on one", "1 on 1", "1:1", "client meeting", "client call",
    "client follow up", "interview follow up", "project deadline",
    "sprint planning", "board meeting", "all hands", "work shift",
    "zoom call", "teams meeting", "google meet", "town hall",
    "quarterly review", "performance review", "hr interview", "job interview",
    "technical interview", "code review", "design review", "product launch",
    "demo day", "conference call", "sales call", "office hours",
    // Arabic
    "مقابلة عمل", "فريق العمل", "عرض تقديمي", "مكالمة عمل", "اجتماع عمل",
    "اجتماع اسبوعي", "اجتماع شهري", "اجتماع طارئ", "اجتماع فريق",
    "تسليم مشروع", "تقرير عمل", "زملاء العمل", "مجلس ادارة", "تقييم اداء",
    "مراجعة كود", "شيفت صباحي", "شيفت مسائي", "اوفر تايم", "اتش ار",
    "اونلاين ميتنج", "جوجل ميت", "سيرة ذاتية",
  ],
  // Strong single words
  [
    // French
    "travail", "boulot", "bureau", "bureaux", "reunion", "reunions",
    "professionnel", "professionnelle", "entretien", "entretiens",
    "conference", "conferences", "projet", "projets", "client", "clients",
    "stage", "stages", "poste", "shift", "emploi", "collegue", "collegues",
    "entreprise", "entreprises", "chantier", "presentation", "presentations",
    "teletravail", "freelance", "seminaire", "livrable", "visio",
    "visioconference", "embauche", "recrutement", "astreinte", "comite",
    "copil", "codir", "devis", "facturation",
    // English
    "work", "job", "jobs", "office", "offices", "meeting", "meetings",
    "conference", "conferences", "presentation", "presentations", "project",
    "projects", "deadline", "deadlines", "interview", "interviews", "client",
    "clients", "shift", "shifts", "career", "business", "colleague",
    "colleagues", "standup", "briefing", "sync", "coworker", "coworkers",
    "sprint", "retrospective", "onboarding", "payroll", "stakeholder",
    "networking", "summit", "overtime", "roster",
    // Arabic
    "شغل", "وظيفة", "وظائف", "مكتب", "مكاتب", "اجتماع", "اجتماعات",
    "دوام", "شيفت", "شيفتات", "مشروع", "مشاريع", "مؤتمر", "مؤتمرات",
    "عميل", "عملاء", "مهني", "شركة", "شركات", "مناوبة", "مناوبات",
    "وردية", "ديدلاين", "انترفيو", "موظف", "برزينتيشن", "ميتنج", "ميتينج",
    "سبرينت", "تاسك", "ترقية", "بونص", "توظيف", "تعيين",
  ],
  // Moderate context-sensitive words
  ["horaire", "planning", "mission", "schedule", "report", "proposal", "pitch", "vendor", "عمل", "مقابلة", "تقرير", "تقارير", "ادارة", "بريف", "زوم", "تيمز"],
  // Override phrases (so "business dinner" / "عشاء عمل" stay work, not personal)
  ["business dinner", "business lunch", "dejeuner d'affaires", "diner d'affaires", "عشاء عمل", "غداء عمل"]
);

// ✈️ Travel & Transportation Keywords (EN / FR / AR)
const TRAVEL_RULES = compileRules(
  // Strong phrases
  [
    // French
    "billet d'avion", "billet de train", "reservation hotel", "reservation vol",
    "reservation train", "sejour hotel", "air france", "royal air maroc",
    "air algerie", "location de voiture", "location voiture",
    "carte d'embarquement", "porte d'embarquement", "enregistrement vol",
    "titre de transport", "aller simple", "aller retour", "chambre d'hotel",
    // English
    "boarding pass", "train station", "flight booking", "hotel booking",
    "hotel reservation", "flight reservation", "travel reservation",
    "flight check in", "car rental", "car hire", "bus ticket", "train ticket",
    "connecting flight", "round trip", "one way", "departure gate",
    "baggage claim", "road trip", "airport transfer", "uber to airport",
    "cruise ship",
    // Arabic
    "رحلة سفر", "رحلة طيران", "تذكرة طيران", "تذكرة قطار", "تذكرة سفر",
    "تذاكر سفر", "حجز فندق", "حجز طيران", "حجز سفر", "حجز تذكرة",
    "حجز قطار", "محطة القطار", "حقائب سفر", "شنطة سفر", "شنط السفر",
    "توصيل مطار", "توصيلة المطار", "تاكسي المطار", "صعود الطائرة",
    "بوابة السفر", "صالة السفر", "قطار النوم", "مصر للطيران",
    "الخطوط السعودية", "رحلة نيلية", "رحلة بحرية", "قرية سياحية",
    "باسبور السفر", "موسم العمرة",
  ],
  // Strong single words
  [
    // French
    "voyage", "voyages", "vol", "vols", "avion", "avions", "aeroport",
    "aeroports", "aerogare", "gare", "gares", "sncf", "tgv", "ouigo",
    "thalys", "eurostar", "blablacar", "flixbus", "easyjet", "ryanair",
    "transavia", "tunisair", "train", "trains", "sejour", "deplacement",
    "croisiere", "embarquement", "correspondance", "terminal", "valise",
    "valises", "bagage", "bagages", "escale", "navette", "itineraire",
    "hotels", "billets",
    // English
    "flight", "flights", "airport", "airports", "airline", "airlines",
    "travel", "trip", "trips", "vacation", "vacations", "transit",
    "cruise", "hostel", "airbnb", "luggage", "baggage", "layover",
    "stopover", "itinerary", "shuttle", "ferry", "hotels", "resort",
    "motel",
    // Arabic
    "سفر", "طيران", "طيارة", "مطار", "مطارات", "قطار", "مغادرة", "سياحة",
    "رحلات", "فنادق", "تذاكر", "ترانزيت", "منتجع", "شاليه", "كروز",
    "عمرة", "جوباص", "بلوباص", "سوبرجيت",
  ],
  // Moderate words (e.g. "فندق" / "hotel" / "رحلة" alone, so location "فندق ..." won't beat a wedding/work title)
  ["hotel", "auberge", "billet", "vacances", "departure", "arrival", "ticket", "tickets", "رحلة", "فندق", "اوتيل", "هوتيل", "تذكرة", "اجازة", "عطلة", "وصول"],
  // Override phrases
  ["business trip", "work trip", "voyage d'affaires", "deplacement professionnel", "رحلة عمل"]
);

// 📄 Official Documents, Legal, Banking & Financial Keywords (EN / FR / AR)
const DOC_RULES = compileRules(
  // Strong phrases
  [
    // French
    "acte notarie", "acte de naissance", "extrait d'acte", "livret de famille",
    "taxe fonciere", "releve bancaire", "compte bancaire", "virement bancaire",
    "carte bancaire", "renouvellement carte", "securite sociale", "carte grise",
    "controle technique", "france travail", "pole emploi", "proces verbal",
    "declaration fiscale", "avis d'echeance", "demande de visa",
    "reunion juridique",
    // English
    "utility bill", "electricity bill", "electric bill", "water bill",
    "gas bill", "internet bill", "phone bill", "tax bill", "medical bill",
    "pay bill", "bill payment", "credit card bill", "tax return", "tax filing",
    "bank statement", "financial statement", "bank transfer", "wire transfer",
    "direct deposit", "mortgage payment", "rent due", "lease renewal",
    "birth certificate", "marriage certificate", "residence permit",
    "green card", "national id", "id card", "driver's license",
    "drivers license", "lease agreement", "rental agreement",
    "power of attorney", "legal document", "official document", "credit card",
    "traffic ticket", "insurance claim", "insurance policy",
    "passport pickup", "passport renewal", "license renewal",
    "vehicle registration", "car registration", "background check",
    "court date", "jury duty", "legal consultation",
    // Arabic
    "جواز سفر", "تجديد جواز", "استلام الباسبور", "استلام البطاقة",
    "استلام الرخصة", "تجديد اقامة", "تجديد رخصة", "تجديد كارت",
    "تجديد باقة", "تفعيل كارت", "بطاقة شخصية", "بطاقة هوية", "بطاقة تموين",
    "بطاقة ضريبية", "رقم قومي", "رخصة قيادة", "رخصة سيارة", "رخصة عربية",
    "عقد ايجار", "عقد بيع", "عقد شقة", "وصل ايجار", "توكيل رسمي",
    "بوليصة تامين", "فاتورة كهرباء", "فاتورة نور", "فاتورة مياه",
    "فاتورة ميه", "فاتورة غاز", "فاتورة نت", "فاتورة تليفون",
    "فاتورة تلفون", "فاتورة موبايل", "شحن عداد", "شحن رصيد",
    "اقرار ضريبي", "مفردات مرتب", "شهادة ميلاد", "شهادة تخرج",
    "قسيمة زواج", "قسيمة طلاق", "قيد عائلي", "معاملة حكومية",
    "سجل مدني", "سجل تجاري", "شهر عقاري", "مصلحة الجوازات",
    "اوراق رسمية", "تحويل بنكي", "تحويل فلوس", "سحب بنكي", "كارت بنك",
    "فيزا بنك", "فيزا مشتريات", "ضمان اجتماعي", "تامينات اجتماعية",
    "فيش وتشبيه", "صحيفة حالة جنائية", "موقف التجنيد", "تقديم فيزا",
    "بصمة فيزا",
  ],
  // Strong single words
  [
    // French
    "passeport", "passeports", "cni", "assurance", "assurances", "mutuelle",
    "contrat", "contrats", "bail", "notaire", "facture", "factures",
    "paiement", "paiements", "banque", "banques", "loyer", "loyers",
    "echeance", "echeancier", "virement", "prelevement", "remboursement",
    "abonnement", "abonnements", "quittance", "quittances", "impot", "impots",
    "attestation", "prefecture", "ameli", "caf", "urssaf", "cpam",
    "amende", "contravention", "salaire", "retraite", "caution",
    "declaration", "recepisse", "ambassade", "consulat", "avocat",
    "huissier", "tribunal", "iban", "cheque", "resiliation",
    // English
    "passport", "passports", "visa", "visas", "insurance", "contract",
    "contracts", "invoice", "invoices", "bills", "payment", "payments",
    "bank", "rent", "installment", "installments", "mortgage",
    "subscription", "subscriptions", "loan", "loans", "tax", "taxes",
    "notary", "notarize", "notarization", "apostille", "affidavit",
    "payslip", "iban", "receipt", "receipts", "utility", "immigration",
    "citizenship", "irs", "dmv", "lawyer", "attorney", "deed",
    "residency", "fine", "embassy", "consulate", "biometrics",
    // Arabic
    "فاتورة", "فواتير", "دفع", "سداد", "تسديد", "بنك", "بنوك", "قسط",
    "اقساط", "ايجار", "مصاريف", "رسوم", "اشتراك", "اشتراكات", "مديونية",
    "مستحقات", "جواز", "باسبور", "تاشيرة", "فيزا", "اقامة", "توكيل",
    "تامين", "تامينات", "ضرائب", "ضريبة", "مستند", "مستندات", "وثيقة",
    "وثائق", "عقود", "تراخيص", "رخصة", "محكمة", "محامي", "قضية",
    "غرامة", "مخالفة", "مخالفات", "معاش", "معاشات", "المرور",
    "سفارة", "قنصلية", "توثيق", "تصديق", "شيك", "كمبيالة", "ايصال",
    "ايداع",
  ],
  // Moderate words
  ["payer", "pay", "credit", "frais", "tuition", "legal", "court", "renewal", "renew", "renouvellement", "dossier", "تجديد", "شهادة", "استمارة", "عقد"],
  // Override phrases (so "health insurance" / "تأمين صحي" / "كشف حساب" / "lawyer meeting" stay documents)
  [
    "health insurance", "dental insurance", "car insurance", "home insurance",
    "life insurance", "travel insurance", "assurance maladie", "assurance sante",
    "assurance habitation", "assurance auto", "assurance vie", "assurance scolaire",
    "mutuelle sante", "تامين صحي", "تامين طبي", "تامين سيارة", "تامين عربية",
    "تامين شامل", "كشف حساب", "كشف حساب بنكي", "عقد عمل",
    "contrat de travail", "permis de conduire", "carte d'identite",
    "carte nationale d'identite", "carte de sejour", "titre de sejour",
    "releve d'identite bancaire", "rib bancaire", "mon rib",
    "quittance de loyer", "avis d'imposition", "declaration d'impots",
    "taxe d'habitation", "bulletin de paie", "fiche de paie",
    "bulletin de salaire", "justificatif de domicile", "carte vitale",
    "rdv prefecture", "convocation prefecture", "visa appointment",
    "lawyer meeting", "موعد السفارة", "ميعاد السفارة",
  ]
);

// 🎓 Education & Learning Keywords (EN / FR / AR)
const EDUCATION_RULES = compileRules(
  // Strong phrases
  [
    // French
    "examen scolaire", "travaux diriges", "travaux pratiques", "inscription scolaire",
    "inscription fac", "rentree scolaire", "bulletin scolaire",
    "cours particulier", "auto ecole", "lecon de conduite",
    "controle de maths", "controle scolaire", "devoir surveille",
    "presentation orale", "stage etudiant",
    // English
    "study group", "study session", "online course", "training course",
    "practice test", "mock test", "school test", "class test", "math test",
    "english test", "french test", "science test", "final test",
    "midterm test", "placement test", "pop quiz", "final exam",
    "driving school", "driving lesson", "lab session",
    // Arabic
    "ورشة عمل", "فصل دراسي", "منحة دراسية", "تقديم جامعة", "تقديم مدرسة",
    "نتيجة الامتحان", "نتيجة الثانوية", "ثانوية عامة", "مراجعة نهائية",
    "درس خصوصي", "مجموعة تقوية", "كورس انجليزي", "كورس فرنساوي",
    "كورس برمجة", "رسالة ماجستير", "مناقشة رسالة", "حفظ قران",
    "تسليم اسايمنت", "تدريب صيفي",
  ],
  // Strong single words
  [
    // French
    "cours", "classe", "classes", "ecole", "ecoles", "universite",
    "universites", "formation", "formations", "professeur", "prof",
    "devoir", "devoirs", "lecon", "lecons", "etude", "etudes", "amphi",
    "lycee", "college", "rattrapage", "soutenance", "examen", "examens",
    "partiel", "partiels", "campus", "revision", "revisions", "etudiant",
    "etudiante", "memoire", "these", "concours", "bac", "baccalaureat",
    "brevet", "doctorat", "rentree", "bibliotheque", "interro", "expose",
    // English
    "course", "class", "classes", "lecture", "lectures", "university",
    "school", "homework", "assignment", "assignments", "study", "studying",
    "workshop", "workshops", "lesson", "lessons", "tutorial", "tutorials",
    "student", "students", "academy", "college", "syllabus", "exam", "exams",
    "quiz", "quizzes", "midterm", "finals", "graduation", "commencement",
    "semester", "thesis", "dissertation", "scholarship", "bootcamp",
    "certification", "degree", "phd", "masters", "bachelor", "tutoring",
    "tutor", "enrollment", "ielts", "toefl",
    // Arabic
    "دراسة", "دراسي", "دراسية", "مدرسة", "مدارس", "مدرسية", "جامعة",
    "جامعات", "جامعي", "محاضرة", "محاضرات", "درس", "دروس", "كورس",
    "كورسات", "دورة", "دورات", "واجب", "واجبات", "اكاديمية", "كلية",
    "كليات", "طالب", "طلاب", "طالبات", "تخرج", "امتحان", "امتحانات",
    "اختبار", "اختبارات", "مذاكرة", "مراجعة", "تسميع", "دبلومة",
    "ماجستير", "دكتوراه", "سيكشن", "سكشن", "اسايمنت", "كويز",
    "ميدترم", "فاينال", "انترنشيب", "حضانة",
  ],
  // Moderate words
  ["atelier", "webinar", "seminar", "تدريب", "بحث"],
  // Override phrases
  [
    "حفل تخرج", "حفلة تخرج", "graduation ceremony", "مشروع تخرج",
    "parent teacher", "parent teacher meeting", "reunion parents",
    "reunion parents profs", "اجتماع اولياء امور", "اولياء امور",
  ]
);

// 🔴 Urgent Keywords (EN / FR / AR)
const URGENT_RULES = compileRules(
  // Strong phrases
  ["ضروري جدا", "هام جدا", "مهم جدا", "اخر موعد", "dernier delai", "a faire vite", "high priority", "top priority", "time sensitive"],
  // Strong single words
  [
    "urgent", "urgente", "urgents", "urgence", "immediat", "immediate",
    "critique", "critiques", "imperatif", "urgency", "emergency",
    "critical", "asap", "urgently",
    "عاجل", "عاجلة", "طارئ", "طارئة", "فوري", "فورا", "مستعجل",
  ],
  // Moderate words (kept softer so "Important family dinner" stays personal)
  ["prioritaire", "prioritaires", "priorite", "important", "importante", "priority", "ضروري", "حرج", "مهم", "هام", "اولوية"]
);

// ✨ Personal & Social Keywords (EN / FR / AR)
const PERSONAL_RULES = compileRules(
  // Strong phrases
  [
    // French
    "faire les courses", "diner en famille", "fete d'anniversaire",
    "soiree entre amis", "pique nique", "saint valentin", "fete des meres",
    // English
    "birthday party", "wedding ceremony", "wedding invitation", "family dinner",
    "friends dinner", "date night", "game night", "coffee with friends",
    "baby shower", "bridal shower", "bachelor party", "happy hour",
    "new year", "hair salon", "car wash", "oil change",
    // Arabic
    "حفل زفاف", "حفلة زفاف", "دعوة فرح", "دعوة زفاف", "عيد ميلاد",
    "عيد جواز", "عيد زواج", "عيد الفطر", "عيد الاضحى", "عيد الميلاد المجيد",
    "شم النسيم", "راس السنة", "قراية فاتحة", "حفل خطوبة", "حفلة خطوبة",
    "حفل عيد ميلاد", "حفلة عيد ميلاد", "حفل عشاء", "عشاء عائلي",
    "غداء عائلي", "غدا عائلي", "عشا عائلي", "تجمع عائلي", "زيارة عائلية",
    "صلة رحم", "خروجة مع الاصدقاء", "حفلة اطفال", "عيد ميلاد اطفال",
    "تنظيف البيت", "صيانة عربية", "تغيير زيت", "غسيل عربية",
  ],
  // Strong single words
  [
    // French
    "anniversaire", "anniversaires", "anniv", "fete", "fetes", "famille",
    "ami", "amis", "amie", "amies", "diner", "dejeuner", "mariage",
    "soiree", "soirees", "sport", "sports", "gym", "fitness", "musculation",
    "courses", "cafe", "cinema", "concert", "concerts", "weekend",
    "cadeau", "cadeaux", "repas", "invitation", "invitations",
    "coiffeur", "barbier", "manucure", "massage", "spa", "piscine",
    "yoga", "pilates", "randonnee", "barbecue", "apero", "resto",
    "restaurant", "theatre", "musee", "shopping", "bapteme", "communion",
    "enterrement", "messe", "noel", "paques", "reveillon", "menage",
    "bricolage", "plombier", "electricien",
    // English
    "birthday", "birthdays", "anniversary", "party", "parties", "family",
    "friend", "friends", "dinner", "dinners", "lunch", "wedding", "weddings",
    "engagement", "workout", "workouts", "gym", "fitness", "yoga", "pilates",
    "coffee", "cinema", "movie", "movies", "shopping", "groceries", "grocery",
    "brunch", "celebration", "celebrations", "haircut", "barber", "salon",
    "massage", "spa", "hiking", "picnic", "bbq", "barbecue", "restaurant",
    "concert", "theater", "museum", "baptism", "church", "prayer", "mosque",
    "funeral", "christmas", "easter", "thanksgiving", "halloween", "plumber",
    "electrician",
    // Arabic
    "حفلة", "حفل", "عائلة", "عائلي", "عائلية", "صديق", "اصدقاء",
    "صديقي", "صحابي", "غداء", "عشاء", "فطار", "افطار", "سحور",
    "زفاف", "فرح", "فرحه", "فرحتنا", "خطوبة", "حنة", "شبكة",
    "سبوع", "عقيقة", "عزاء", "قداس", "صلاة", "صيام", "معازيم",
    "رياضة", "جيم", "تمرين", "تمارين", "بادل", "سباحة", "يوجا",
    "كورة", "ماتش", "نادي", "قهوة", "كافيه", "مطعم", "تسوق",
    "شوبينج", "سينما", "مسرح", "شخصي", "عزومة", "احتفال", "خروجة",
    "تنزه", "سهرة", "قعدة", "تورتة", "هدية", "هدايا", "صالون",
    "كوافير", "حلاق", "مساج", "سبا", "فوتوسيشن", "سباك", "كهربائي",
    "نجار", "صيانة",
  ],
  // Moderate words
  ["match", "drinks", "دعوة", "شراء", "عيد", "مول"],
  // Override phrases
  ["كتب كتاب"]
);

const CATEGORY_RULES: Record<ActiveCategory, WeightedRule[]> = {
  health: HEALTH_RULES,
  work: WORK_RULES,
  travel: TRAVEL_RULES,
  documents: DOC_RULES,
  education: EDUCATION_RULES,
  urgent: URGENT_RULES,
  personal: PERSONAL_RULES,
};

// Link URL domain hints
const LINK_DOMAIN_HINTS: Array<{ pattern: RegExp; category: DomainCategory; weight: number }> = [
  { pattern: /(?:doctolib|qare|maiia|keldoc|vezeeta|zocdoc|mychart)/i, category: "health", weight: 4 },
  { pattern: /(?:booking\.com|airbnb|skyscanner|expedia|kayak|airfrance|sncf|trainline|ryanair|easyjet|egyptair|emirates|lufthansa|flightaware)/i, category: "travel", weight: 4 },
  { pattern: /(?:impots\.gouv|ameli\.fr|caf\.fr|service-public\.fr|ants\.gouv|france-visas|vfsglobal|urssaf|docusign|stripe\.com|paypal\.com)/i, category: "documents", weight: 4 },
  { pattern: /(?:coursera|udemy|edx\.org|khanacademy|classroom\.google|moodle|blackboard|instructure|duolingo)/i, category: "education", weight: 4 },
  { pattern: /(?:eventbrite|ticketmaster|opentable|thefork|lafourchette|imdb\.com|strava\.com)/i, category: "personal", weight: 3.5 },
  { pattern: /(?:zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|calendly\.com|slack\.com|github\.com|gitlab\.com|jira|figma\.com|notion\.so|asana\.com)/i, category: "work", weight: 2.5 },
];

// Contact email hints
const EMAIL_DOMAIN_HINTS: Array<{ pattern: RegExp; category: DomainCategory; weight: number }> = [
  { pattern: /(?:\.edu\b|\.ac\.[a-z]{2}\b|univ|school|academy)/i, category: "education", weight: 2.5 },
  { pattern: /(?:clinic|hospital|medical|health|pharma|dental|doctolib)/i, category: "health", weight: 2.5 },
  { pattern: /(?:airline|airways|hotel|travel|booking|airbnb|sncf)/i, category: "travel", weight: 2.5 },
  { pattern: /(?:\.gov\b|\.gouv\.|tax|bank|insurance|assurance|notaire|legal|billing)/i, category: "documents", weight: 2.5 },
];

function scoreKeywords(
  normText: string,
  rawText: string,
  multiplier: number,
  scores: Record<ActiveCategory, number>,
  capPerCategory?: number
): void {
  if (!normText) return;

  for (const cat of CATEGORY_TIE_BREAK_ORDER) {
    let catScore = 0;
    for (const rule of CATEGORY_RULES[cat]) {
      if (rule.regex.test(normText)) {
        catScore += rule.weight;
      }
    }

    // Structural pattern signals (doctor titles, dosages, airline flight codes)
    if (cat === "health") {
      if (AR_DOCTOR_PREFIX_REGEX.test(rawText)) {
        catScore += 2.5;
      }
      if (MEDICAL_DOSAGE_REGEX.test(rawText)) {
        catScore += 3;
      }
    } else if (cat === "travel") {
      if (FLIGHT_CODE_REGEX.test(rawText)) {
        catScore += 4;
      }
    }

    if (catScore > 0) {
      const added = catScore * multiplier;
      scores[cat] += capPerCategory !== undefined ? Math.min(added, capPerCategory) : added;
    }
  }
}

function hasDomainMatch(scores: Record<ActiveCategory, number>): boolean {
  return DOMAIN_CATEGORIES.some((cat) => scores[cat] > 0);
}

/**
 * Categorizes an event into a semantic category based on its real content (title, notes, location, link, email, source).
 * - Uses two-stage weighted scoring: title (×4) leads, while notes (×1) and location (×0.4) are capped
 *   when title already establishes a domain category so boilerplate footers or venue names (e.g. a wedding at a hotel)
 *   never hijack the event's real category.
 * - Attachments (PDF or image) are just a medium, NOT a category.
 */
export function categorizeEvent(event: IQXOEvent): EventCategory {
  const src = (event.source || "").toLowerCase();

  // 1. Explicit work shift sources
  if (src === "work_schedule" || src === "work_schedule_virtual" || src === "work" || src.startsWith("work_")) {
    return "work";
  }

  const rawTitle = event.title || "";
  const rawNotes = event.notes || "";
  const rawLocation = event.location || "";

  const normTitle = normalizeCategoryText(rawTitle);
  const normNotes = normalizeCategoryText(rawNotes);
  const normLocation = normalizeCategoryText(rawLocation);

  const scores: Record<ActiveCategory, number> = {
    health: 0,
    work: 0,
    travel: 0,
    documents: 0,
    education: 0,
    urgent: 0,
    personal: 0,
  };

  // Stage 1: Primary title signal (×4)
  scoreKeywords(normTitle, rawTitle, 4, scores);
  const titleHasDomain = hasDomainMatch(scores);

  // Stage 2: Secondary notes & structured metadata (capped at 5 per category if title already chose a domain)
  const notesCap = titleHasDomain ? 5 : undefined;
  scoreKeywords(normNotes, rawNotes, 1, scores, notesCap);

  const linkText = event.link || "";
  if (linkText) {
    for (const hint of LINK_DOMAIN_HINTS) {
      if (hint.pattern.test(linkText)) {
        scores[hint.category] += titleHasDomain ? Math.min(hint.weight, 3) : hint.weight;
      }
    }
  }

  const emailText = event.email || "";
  if (emailText) {
    for (const hint of EMAIL_DOMAIN_HINTS) {
      if (hint.pattern.test(emailText)) {
        scores[hint.category] += titleHasDomain ? Math.min(hint.weight, 2) : hint.weight;
      }
    }
  }

  // Stage 3: Location tie-breaker (×0.4, capped at 3 when title or notes already chose a domain)
  const contentHasDomain = hasDomainMatch(scores);
  scoreKeywords(normLocation, rawLocation, 0.4, scores, contentHasDomain ? 3 : undefined);

  let bestCategory: ActiveCategory = "personal";
  let bestScore = 0;

  for (const cat of CATEGORY_TIE_BREAK_ORDER) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCategory = cat;
    }
  }

  // Fallback when no keywords matched at all: regular everyday tasks default to 'personal'
  return bestScore > 0 ? bestCategory : "personal";
}

/**
 * Returns full presentation metadata (label, emoji, color, bg, border) for an event's category.
 * Fully localized for English, French, and Arabic.
 */
export function getEventCategoryDetails(
  event: IQXOEvent,
  language: string = "en"
): CategoryDetails {
  const cat = categorizeEvent(event);

  switch (cat) {
    case "health":
      return {
        category: "health",
        label: language === "ar" ? "صحة" : language === "fr" ? "Santé" : "Health",
        emoji: "🏥",
        color: "text-emerald-400",
        bg: "bg-emerald-500/10",
        border: "border-emerald-500/20",
      };
    case "work":
      return {
        category: "work",
        label: language === "ar" ? "عمل" : language === "fr" ? "Travail" : "Work",
        emoji: "💼",
        color: "text-cyan-400",
        bg: "bg-cyan-500/10",
        border: "border-cyan-500/20",
      };
    case "travel":
      return {
        category: "travel",
        label: language === "ar" ? "سفر" : language === "fr" ? "Voyage" : "Travel",
        emoji: "✈️",
        color: "text-sky-400",
        bg: "bg-sky-500/10",
        border: "border-sky-500/20",
      };
    case "documents":
      return {
        category: "documents",
        label: language === "ar" ? "مستندات" : language === "fr" ? "Documents" : "Documents",
        emoji: "📄",
        color: "text-amber-400",
        bg: "bg-amber-500/10",
        border: "border-amber-500/20",
      };
    case "education":
      return {
        category: "education",
        label: language === "ar" ? "دراسة" : language === "fr" ? "Études" : "Education",
        emoji: "🎓",
        color: "text-indigo-400",
        bg: "bg-indigo-500/10",
        border: "border-indigo-500/20",
      };
    case "urgent":
      return {
        category: "urgent",
        label: language === "ar" ? "عاجل" : language === "fr" ? "Urgent" : "Urgent",
        emoji: "🔴",
        color: "text-red-400",
        bg: "bg-red-500/10",
        border: "border-red-500/20",
      };
    case "other":
      return {
        category: "other",
        label: language === "ar" ? "أخرى" : language === "fr" ? "Autre" : "Other",
        emoji: "📌",
        color: "text-slate-400",
        bg: "bg-slate-500/10",
        border: "border-slate-500/20",
      };
    case "personal":
    default:
      return {
        category: "personal",
        label: language === "ar" ? "شخصي" : language === "fr" ? "Personnel" : "Personal",
        emoji: "✨",
        color: "text-purple-400",
        bg: "bg-purple-500/10",
        border: "border-purple-500/20",
      };
  }
}

/**
 * Checks if an event is considered an official document/administrative event.
 */
export function isDocumentEvent(event: IQXOEvent): boolean {
  return categorizeEvent(event) === "documents";
}
