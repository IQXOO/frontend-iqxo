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

// Arabic words where adding "ال" forms an unrelated common word/name (e.g. إلهام -> الهام)
const NO_AL_PREFIX_ARABIC = new Set(["هام", "حرج"]);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalizes text across Arabic, French, and English:
 * - Lowercases text
 * - Strips Latin accents/diacritics (e.g. médecin -> medecin, échéance -> echeance)
 * - Expands French ligatures (œ -> oe, æ -> ae)
 * - Normalizes smart/curly apostrophes and hyphens/dashes
 * - Strips zero-width/directional marks, Arabic diacritics (tashkeel), and tatweel
 * - Normalizes Arabic letter variants: (أ, إ, آ, ٱ -> ا), (ة -> ه), (ى -> ي)
 * - Collapses all whitespace (including NBSP & newlines)
 */
export function normalizeCategoryText(text: string): string {
  if (!text) return "";
  // Recompose first so any decomposed Arabic letters (ا+ٔ, ا+ٕ, و+ٔ, ي+ٔ) become NFC before mapping
  let s = text.normalize("NFC").toLowerCase();
  // Strip Latin accents only on non-Arabic runs so Arabic أ/ؤ/ئ are not NFD-decomposed
  s = s.replace(/[^\u0600-\u06FF]+/g, (chunk) =>
    chunk.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  );
  // Expand ligatures & normalize curly apostrophes
  s = s.replace(/œ/g, "oe").replace(/æ/g, "ae");
  s = s.replace(/[’‘ʼ`´]/g, "'");
  // Strip zero-width & directional formatting chars
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "");
  // Strip Arabic Tashkeel & Tatweel
  s = s.replace(/[\u064B-\u0652\u0670\u0640]/g, "");
  // Normalize Arabic letter variants
  s = s.replace(/[إأآٱ]/g, "ا");
  s = s.replace(/ة/g, "ه");
  s = s.replace(/ى/g, "ي");
  // Normalize hyphens/dashes to spaces so "check-up" and "check up" match identically
  s = s.replace(/[-–—]+/g, " ");
  // Collapse whitespace (including NBSP / newlines)
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Builds a Unicode-aware boundary-protected regex for a single word or multi-word phrase.
 * For Arabic tokens (>= 3 chars), supports common definite article and proclitic prefixes
 * (ال، وال، بال، كال، فال، لل، و، ب، ل) so "الطبيب", "للطبيب", "والشغل" match "طبيب", "شغل".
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
      return `(?:[وفبكل])?${escapeRegExp(token)}`;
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
    "examen medical", "suivi medical", "analyse medicale", "analyses medicales",
    "analyse de sang", "laboratoire d'analyses", "seance kine",
    // English
    "check up", "blood test", "ct scan", "x ray", "emergency room",
    "general practitioner", "urgent care", "medical appointment",
    "doctor appointment", "dental appointment", "medical follow up",
    "doctor follow up", "annual physical", "physical therapy",
    // Arabic
    "متابعة طبية", "استشارة طبية", "عملية جراحية", "علاج طبيعي", "فحص دوري",
    "فحص طبي", "تحليل دم", "معمل تحاليل", "كشف طبي", "كشف دكتور",
    "كشف عيادة", "كشف اسنان", "كشف باطنة", "كشف جلدية", "كشف عيون",
    "كشف نظر", "طبيب اسنان", "دكتور اسنان", "طبيب اطفال", "دكتور اطفال",
    "عيادة اطفال", "طبيب عيون", "دكتور عيون", "عيادة عيون", "طبيب نفسي",
    "دكتور نفسي", "علاج نفسي", "تقرير طبي", "شهادة طبية", "موعد طبي",
  ],
  // Strong single words
  [
    // French
    "medecin", "medecins", "docteur", "docteurs", "dr", "dr.", "medical", "medicale",
    "sante", "clinique", "cliniques", "hopital", "hopitaux", "dentiste", "dentistes",
    "dentaire", "medicament", "medicaments", "ordonnance", "ordonnances",
    "pharmacie", "pharmacies", "vaccin", "vaccins", "vaccination", "consultation",
    "consultations", "laboratoire", "radiologie", "radiographie", "echographie",
    "irm", "scanner", "ophtalmo", "ophtalmologue", "kine", "kinesitherapeute",
    "osteo", "osteopathe", "cardiologue", "pediatre", "gynecologue",
    "dermatologue", "psychiatre", "psychologue", "chirurgien", "chirurgie",
    "infirmier", "infirmiere", "urgences", "maladie", "doctolib", "qare",
    "traitement", "traitements", "posologie", "allergologue", "orl",
    // English
    "doctor", "doctors", "dr", "dr.", "medical", "health", "clinic", "clinics",
    "hospital", "hospitals", "dentist", "dentists", "dental", "medicine",
    "medication", "medications", "meds", "prescription", "prescriptions", "rx",
    "therapy", "therapist", "physiotherapy", "pharmacy", "pharmacies",
    "vaccine", "vaccines", "vaccination", "checkup", "laboratory", "radiology",
    "ultrasound", "ultrasounds", "mri", "xray", "consultation", "physician",
    "physicians", "surgeon", "pediatrician", "pediatrics", "cardiology",
    "cardiologist", "dermatology", "dermatologist", "ophthalmology",
    "optometrist", "psychiatrist", "psychologist", "gynecologist", "obgyn",
    "nurse", "gp",
    // Arabic
    "طبيب", "طبيبة", "اطباء", "دكتور", "دكتورة", "دكاترة", "مستشفى", "مستشفيات",
    "عيادة", "عيادات", "صحة", "صحي", "صحية", "طبي", "طبية", "دواء", "ادوية",
    "علاج", "اسنان", "فحص", "فحوصات", "تحليل", "تحاليل", "مختبر", "روشتة",
    "صيدلية", "صيدليات", "لقاح", "تطعيم", "تطعيمات", "اشعة", "مريض", "مريضة",
    "جراحة", "طوارئ", "ممرض", "ممرضة", "جلدية", "باطنة", "سونار", "رنين",
  ],
  // Moderate context-sensitive words
  ["lab", "patient", "soin", "soins", "كشف", "استشارة", "نفسي"],
  // Override phrases (beats other categories when matched)
  ["sick leave", "arret maladie", "conge maladie", "اجازة مرضية"]
);

// 💼 Work & Professional Keywords (EN / FR / AR)
const WORK_RULES = compileRules(
  // Strong phrases
  [
    // French
    "point d'equipe", "point hebdo", "call client", "appel client", "rdv client",
    "rdv pro", "entretien d'embauche", "compte rendu", "cahier des charges",
    // English
    "team sync", "one on one", "1:1", "client meeting", "client call",
    "client follow up", "interview follow up", "project deadline", "sprint planning",
    "board meeting", "all hands", "work shift",
    // Arabic
    "مقابلة عمل", "فريق العمل", "عرض تقديمي", "مكالمة عمل", "اجتماع عمل",
    "تسليم مشروع", "تقرير عمل", "زملاء العمل", "مجلس ادارة",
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
    // English
    "work", "job", "jobs", "office", "offices", "meeting", "meetings",
    "conference", "conferences", "presentation", "presentations", "project",
    "projects", "deadline", "deadlines", "interview", "interviews", "client",
    "clients", "shift", "shifts", "career", "business", "colleague",
    "colleagues", "standup", "briefing", "sync", "coworker", "coworkers",
    "sprint", "retrospective", "onboarding", "payroll",
    // Arabic
    "شغل", "وظيفة", "وظائف", "مكتب", "مكاتب", "اجتماع", "اجتماعات",
    "دوام", "شيفت", "شيفتات", "مشروع", "مشاريع", "مؤتمر", "مؤتمرات",
    "عميل", "عملاء", "مهني", "شركة", "شركات", "مناوبة", "مناوبات",
    "وردية", "ديدلاين", "انترفيو", "موظف", "برزينتيشن",
  ],
  // Moderate context-sensitive words
  ["horaire", "planning", "mission", "schedule", "report", "proposal", "عمل", "مقابلة", "تقرير", "تقارير", "ادارة"]
);

// ✈️ Travel & Transportation Keywords (EN / FR / AR)
const TRAVEL_RULES = compileRules(
  // Strong phrases
  [
    // French
    "billet d'avion", "billet de train", "reservation hotel", "reservation vol",
    "reservation train", "sejour hotel", "air france", "location de voiture",
    "carte d'embarquement", "titre de transport",
    // English
    "boarding pass", "train station", "flight booking", "hotel booking",
    "hotel reservation", "flight reservation", "travel reservation",
    "flight check in", "car rental", "bus ticket", "train ticket",
    // Arabic
    "رحلة سفر", "رحلة طيران", "تذكرة طيران", "تذكرة قطار", "تذكرة سفر",
    "تذاكر سفر", "حجز فندق", "حجز طيران", "حجز سفر", "حجز تذكرة",
    "حجز قطار", "محطة القطار", "حقائب سفر", "شنطة سفر", "شنط السفر",
    "توصيل مطار", "صعود الطائرة", "بوابة السفر",
  ],
  // Strong single words
  [
    // French
    "voyage", "voyages", "vol", "vols", "avion", "avions", "aeroport",
    "aeroports", "aerogare", "gare", "gares", "sncf", "tgv", "eurostar",
    "train", "trains", "sejour", "deplacement", "croisiere", "embarquement",
    "terminal", "valise", "valises", "bagage", "bagages", "escale", "navette",
    "itineraire", "hotels", "billets",
    // English
    "flight", "flights", "airport", "airports", "airline", "airlines",
    "travel", "trip", "trips", "vacation", "vacations", "transit",
    "cruise", "hostel", "airbnb", "luggage", "baggage", "layover",
    "itinerary", "shuttle", "ferry", "hotels",
    // Arabic
    "سفر", "طيران", "طيارة", "مطار", "مطارات", "قطار", "مغادرة", "سياحة",
    "رحلات", "فنادق", "تذاكر",
  ],
  // Moderate words (e.g. "فندق" / "hotel" / "رحلة" alone, so location "فندق ..." won't beat a wedding/work title)
  ["hotel", "billet", "vacances", "departure", "arrival", "ticket", "tickets", "رحلة", "فندق", "تذكرة", "اجازة", "عطلة", "وصول"],
  // Override phrases
  ["business trip", "work trip", "voyage d'affaires", "deplacement professionnel", "رحلة عمل"]
);

// 📄 Official Documents, Legal, Banking & Financial Keywords (EN / FR / AR)
const DOC_RULES = compileRules(
  // Strong phrases
  [
    // French
    "acte notarie", "taxe fonciere", "releve bancaire", "compte bancaire",
    "securite sociale", "carte grise", "controle technique",
    "france travail", "pole emploi", "proces verbal",
    // English
    "utility bill", "electricity bill", "electric bill", "water bill",
    "gas bill", "internet bill", "phone bill", "tax bill", "medical bill",
    "pay bill", "bill payment", "tax return", "bank statement",
    "financial statement", "birth certificate", "marriage certificate",
    "residence permit", "green card", "national id", "id card",
    "driver's license", "drivers license", "lease agreement", "rental agreement",
    "power of attorney", "legal document", "official document", "credit card",
    "traffic ticket", "insurance claim",
    // Arabic
    "جواز سفر", "تجديد جواز", "تجديد اقامة", "بطاقة شخصية", "بطاقة هوية",
    "رقم قومي", "رخصة قيادة", "رخصة سيارة", "عقد ايجار", "عقد بيع",
    "توكيل رسمي", "بوليصة تامين", "فاتورة كهرباء", "فاتورة مياه",
    "فاتورة غاز", "فاتورة نت", "فاتورة تليفون", "اقرار ضريبي",
    "مفردات مرتب", "شهادة ميلاد", "شهادة تخرج", "قيد عائلي",
    "معاملة حكومية", "سجل مدني", "شهر عقاري", "مصلحة الجوازات",
    "اوراق رسمية", "تحويل بنكي", "كارت بنك", "فيزا بنك", "ضمان اجتماعي",
  ],
  // Strong single words
  [
    // French
    "passeport", "passeports", "cni", "assurance", "assurances", "mutuelle",
    "contrat", "contrats", "bail", "notaire", "facture", "factures",
    "paiement", "paiements", "banque", "banques", "loyer", "loyers",
    "echeance", "virement", "prelevement", "remboursement", "abonnement",
    "abonnements", "quittance", "quittances", "impot", "impots",
    "attestation", "prefecture", "ameli", "caf", "urssaf", "cpam",
    "amende", "salaire", "retraite", "caution", "declaration",
    // English
    "passport", "passports", "visa", "visas", "insurance", "contract",
    "contracts", "invoice", "invoices", "bills", "payment", "payments",
    "bank", "rent", "installment", "installments", "mortgage",
    "subscription", "subscriptions", "loan", "loans", "tax", "taxes",
    "notary", "affidavit", "payslip", "iban", "receipt", "receipts",
    "utility", "immigration", "citizenship", "irs", "dmv", "lawyer",
    "attorney", "deed", "residency", "fine",
    // Arabic
    "فاتورة", "فواتير", "دفع", "سداد", "تسديد", "بنك", "بنوك", "قسط",
    "اقساط", "ايجار", "مصاريف", "رسوم", "اشتراك", "اشتراكات", "مديونية",
    "مستحقات", "جواز", "باسبور", "تاشيرة", "فيزا", "اقامة", "توكيل",
    "تامين", "تامينات", "ضرائب", "ضريبة", "مستند", "مستندات", "وثيقة",
    "وثائق", "عقود", "تراخيص", "رخصة", "محكمة", "محامي", "قضية",
    "غرامة", "مخالفة", "مخالفات", "معاش", "معاشات", "المرور",
  ],
  // Moderate words
  ["payer", "pay", "credit", "frais", "tuition", "legal", "court", "renewal", "renew", "renouvellement", "dossier", "تجديد", "شهادة", "استمارة", "عقد"],
  // Override phrases (so "health insurance" / "تأمين صحي" / "كشف حساب" stay documents, not health/work)
  [
    "health insurance", "dental insurance", "car insurance", "home insurance",
    "life insurance", "travel insurance", "assurance maladie", "assurance sante",
    "assurance habitation", "assurance auto", "assurance vie", "mutuelle sante",
    "تامين صحي", "تامين طبي", "تامين سيارة", "تامين شامل",
    "كشف حساب", "كشف حساب بنكي", "عقد عمل", "contrat de travail",
    "permis de conduire", "carte d'identite", "carte nationale d'identite",
    "carte de sejour", "titre de sejour", "releve d'identite bancaire",
    "rib bancaire", "mon rib", "quittance de loyer", "avis d'imposition",
    "declaration d'impots", "taxe d'habitation", "bulletin de paie",
    "fiche de paie", "bulletin de salaire", "justificatif de domicile",
    "carte vitale",
  ]
);

// 🎓 Education & Learning Keywords (EN / FR / AR)
const EDUCATION_RULES = compileRules(
  // Strong phrases
  [
    // French
    "examen scolaire", "travaux diriges", "travaux pratiques", "inscription scolaire",
    // English
    "study group", "online course", "training course", "practice test",
    "mock test", "school test", "class test", "math test", "english test",
    "french test", "science test", "final test", "midterm test",
    "placement test", "pop quiz",
    // Arabic
    "ورشة عمل", "فصل دراسي", "منحة دراسية", "تقديم جامعة", "نتيجة الامتحان",
  ],
  // Strong single words
  [
    // French
    "cours", "classe", "classes", "ecole", "ecoles", "universite",
    "universites", "formation", "formations", "professeur", "prof",
    "devoir", "devoirs", "lecon", "lecons", "etude", "etudes", "amphi",
    "lycee", "college", "rattrapage", "soutenance", "examen", "examens",
    "partiel", "partiels", "campus", "revision", "revisions", "etudiant",
    "etudiante", "memoire", "these", "concours", "bac", "brevet",
    "doctorat", "rentree", "bibliotheque",
    // English
    "course", "class", "classes", "lecture", "lectures", "university",
    "school", "homework", "assignment", "assignments", "study", "studying",
    "workshop", "workshops", "lesson", "lessons", "tutorial", "tutorials",
    "student", "students", "academy", "college", "syllabus", "exam", "exams",
    "quiz", "quizzes", "graduation", "semester", "thesis", "dissertation",
    "scholarship", "bootcamp", "certification", "degree", "ielts", "toefl",
    // Arabic
    "دراسة", "دراسي", "دراسية", "مدرسة", "مدارس", "مدرسية", "جامعة",
    "جامعات", "جامعي", "محاضرة", "محاضرات", "درس", "دروس", "كورس",
    "كورسات", "دورة", "دورات", "واجب", "واجبات", "اكاديمية", "كلية",
    "كليات", "طالب", "طلاب", "طالبات", "تخرج", "امتحان", "امتحانات",
    "اختبار", "اختبارات", "مذاكرة", "مراجعة",
  ],
  // Moderate words
  ["atelier", "تدريب", "بحث"],
  // Override phrases
  ["حفل تخرج", "حفلة تخرج", "graduation ceremony", "مشروع تخرج"]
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
    "faire les courses", "diner en famille", "fete d'anniversaire", "soiree entre amis",
    // English
    "birthday party", "wedding ceremony", "wedding invitation", "family dinner",
    "friends dinner", "date night", "coffee with friends",
    // Arabic
    "حفل زفاف", "حفلة زفاف", "دعوة فرح", "دعوة زفاف", "عيد ميلاد",
    "حفل خطوبة", "حفلة خطوبة", "حفل عيد ميلاد", "حفلة عيد ميلاد",
    "حفل عشاء", "عشاء عائلي", "غداء عائلي", "تجمع عائلي",
    "خروجة مع الاصدقاء", "حفلة اطفال", "عيد ميلاد اطفال",
  ],
  // Strong single words
  [
    // French
    "anniversaire", "anniversaires", "anniv", "fete", "fetes", "famille",
    "ami", "amis", "amie", "amies", "diner", "dejeuner", "mariage",
    "soiree", "soirees", "sport", "sports", "gym", "fitness", "musculation",
    "courses", "cafe", "cinema", "concert", "concerts", "weekend",
    "cadeau", "cadeaux", "repas", "invitation", "invitations",
    // English
    "birthday", "birthdays", "anniversary", "party", "parties", "family",
    "friend", "friends", "dinner", "dinners", "lunch", "wedding", "weddings",
    "workout", "workouts", "coffee", "cinema", "movie", "movies",
    "shopping", "brunch", "celebration", "celebrations",
    // Arabic
    "حفلة", "حفل", "عائلة", "عائلي", "عائلية", "صديق", "اصدقاء",
    "صديقي", "صحابي", "غداء", "عشاء", "زفاف", "فرح", "فرحه", "فرحتنا",
    "خطوبة", "معازيم", "رياضة", "جيم", "تمرين", "تمارين", "قهوة",
    "تسوق", "سينما", "شخصي", "عزومة", "احتفال", "خروجة", "تنزه", "سهرة",
  ],
  // Moderate words
  ["match", "دعوة", "شراء", "عيد"]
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

function scoreText(normText: string, multiplier: number, scores: Record<ActiveCategory, number>): void {
  if (!normText) return;
  for (const cat of CATEGORY_TIE_BREAK_ORDER) {
    let catScore = 0;
    for (const rule of CATEGORY_RULES[cat]) {
      if (rule.regex.test(normText)) {
        catScore += rule.weight;
      }
    }
    if (catScore > 0) {
      scores[cat] += catScore * multiplier;
    }
  }
}

/**
 * Categorizes an event into a semantic category based on its real content (title, notes, location, source).
 * - Title has highest weight (×3), notes secondary weight (×1), location low tie-breaker weight (×0.4)
 *   so venue words (e.g. a wedding or conference at a hotel) never override the actual event title.
 * - Attachments (PDF or image) are just a medium, NOT a category.
 */
export function categorizeEvent(event: IQXOEvent): EventCategory {
  const src = (event.source || "").toLowerCase();

  // 1. Explicit work shift sources
  if (src === "work_schedule" || src === "work_schedule_virtual" || src === "work" || src.startsWith("work_")) {
    return "work";
  }

  const normTitle = normalizeCategoryText(event.title || "");
  const normNotes = normalizeCategoryText(event.notes || "");
  const normLocation = normalizeCategoryText(event.location || "");

  const scores: Record<ActiveCategory, number> = {
    health: 0,
    work: 0,
    travel: 0,
    documents: 0,
    education: 0,
    urgent: 0,
    personal: 0,
  };

  scoreText(normTitle, 3, scores);
  scoreText(normNotes, 1, scores);
  scoreText(normLocation, 0.4, scores);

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
