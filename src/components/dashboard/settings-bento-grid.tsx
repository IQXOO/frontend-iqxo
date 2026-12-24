"use client"

import { motion } from "framer-motion"
import {
  Palette,
  CreditCard,
  Moon,
  Sun,
  ChevronRight,
  Globe,
  Sparkles,
} from "lucide-react"
import { useApp } from "@/lib/store"
import { FREE_ACCESS_MODE, shouldShowBillingPopup } from "@/lib/billing-utils"
import { BrandLogo } from "../brand-logo"

interface SettingsBentoGridProps {
  onOpenBilling?: () => void
}

export function SettingsBentoGrid({ onOpenBilling }: SettingsBentoGridProps) {
  const {
    theme,
    toggleTheme,
    language,
    toggleLanguage,
    planStatus,
    planResolved,
  } = useApp()
  const isRTL = language === "ar"
  const canOpenBilling = shouldShowBillingPopup(planResolved, planStatus)

  const sections = [
    {
      id: "preferences",
      title:
        language === "ar"
          ? "التفضيلات"
          : language === "fr"
            ? "Préférences"
            : "Preferences",
      subtitle:
        language === "ar"
          ? "خصص تجربتك"
          : language === "fr"
            ? "Personnalisez votre expérience"
            : "Make it yours",
      icon: Palette,
      color: "from-blue-500/15 to-blue-500/5",
      iconBg: "bg-blue-500/10",
      iconColor: "text-blue-400",
      items: [
        {
          icon: theme === "dark" ? Moon : Sun,
          label:
            language === "ar"
              ? "المظهر"
              : language === "fr"
                ? "Apparence"
                : "Appearance",
          description:
            theme === "dark"
              ? language === "ar"
                ? "الوضع الداكن"
                : language === "fr"
                  ? "Mode sombre"
                  : "Dark mode"
              : language === "ar"
                ? "الوضع الفاتح"
                : language === "fr"
                  ? "Mode clair"
                  : "Light mode",
          action: (
            <motion.button
              onClick={toggleTheme}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              className="p-2.5 rounded-xl bg-secondary/50 hover:bg-secondary transition-colors"
            >
              {theme === "dark" ? (
                <Moon className="w-4 h-4 text-blue-400" strokeWidth={1.5} />
              ) : (
                <Sun className="w-4 h-4 text-amber-400" strokeWidth={1.5} />
              )}
            </motion.button>
          ),
        },
        {
          icon: Globe,
          label:
            language === "ar"
              ? "اللغة"
              : language === "fr"
                ? "Langue"
                : "Language",
          description:
            language === "ar"
              ? "العربية"
              : language === "fr"
                ? "Français"
                : "English",
          action: (
            <motion.button
              onClick={toggleLanguage}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="px-3 py-1.5 rounded-lg bg-secondary/50 hover:bg-secondary transition-colors text-xs font-semibold text-foreground"
            >
              {language.toUpperCase()}
            </motion.button>
          ),
        },
      ],
    },
    ...(!FREE_ACCESS_MODE
      ? [
          {
            id: "billing",
            title:
              language === "ar"
                ? "الفواتير"
                : language === "fr"
                  ? "Abonnement"
                  : "Billing",
            subtitle:
              language === "ar"
                ? "استثمر في راحة بالك"
                : language === "fr"
                  ? "Investissez dans votre sérénité"
                  : "Invest in your peace of mind",
            icon: CreditCard,
            color: "from-emerald-500/15 to-emerald-500/5",
            iconBg: "bg-emerald-500/10",
            iconColor: "text-emerald-400",
            items: [
              {
                icon: Sparkles,
                label:
                  !planResolved
                    ? language === "ar"
                      ? "جارٍ التحقق"
                      : language === "fr"
                        ? "Vérification"
                        : "Checking plan"
                    : planStatus === "pro"
                      ? language === "ar"
                        ? "الخطة الحالية"
                        : language === "fr"
                          ? "Formule actuelle"
                          : "Current Plan"
                      : language === "ar"
                        ? "الخطة الحالية"
                        : language === "fr"
                          ? "Formule actuelle"
                          : "Current Plan",
                description:
                  !planResolved
                    ? language === "ar"
                      ? "جارٍ التحقق من خطتك..."
                      : language === "fr"
                        ? "Vérification de votre formule..."
                        : "Checking your plan..."
                    : planStatus === "pro"
                      ? language === "ar"
                        ? "Pro - وصول كامل"
                        : language === "fr"
                          ? "Pro - Accès complet"
                          : "Pro - Full access"
                      : language === "ar"
                        ? "مجاني - ميزات محدودة"
                        : language === "fr"
                          ? "Gratuit - Fonctionnalités limitées"
                          : "Free - Limited features",
                action: (
                  <motion.button
                    onClick={() => {
                      if (canOpenBilling) onOpenBilling?.()
                    }}
                    whileHover={{ scale: canOpenBilling ? 1.02 : 1 }}
                    whileTap={{ scale: canOpenBilling ? 0.98 : 1 }}
                    disabled={!canOpenBilling}
                    className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      canOpenBilling
                        ? "bg-gradient-to-r from-blue-500/80 to-purple-500/80 hover:from-blue-500 hover:to-purple-500 text-white"
                        : "bg-secondary/50 text-muted-foreground cursor-not-allowed"
                    }`}
                  >
                    {planResolved && planStatus === "pro"
                      ? language === "ar"
                        ? "نشطة"
                        : language === "fr"
                          ? "Actif"
                          : "Active"
                      : language === "ar"
                        ? "ترقية"
                        : language === "fr"
                          ? "Passer à Pro"
                          : "Upgrade"}
                    <ChevronRight className="w-3 h-3" strokeWidth={2} />
                  </motion.button>
                ),
              },
            ],
          },
        ]
      : []),
  ]

  return (
    <div className={`px-5 py-6 space-y-5 ${isRTL ? "dir-rtl text-right" : ""}`}>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-foreground tracking-tight">
          {language === "ar"
            ? "الإعدادات"
            : language === "fr"
              ? "Paramètres"
              : "Settings"}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {language === "ar" ? (
            <>
              اجعل <BrandLogo as="span" className="text-sm font-medium align-baseline" /> ملكك
            </>
          ) : language === "fr" ? (
            <>
              Personnalisez votre expérience <BrandLogo as="span" className="text-sm font-medium align-baseline" />
            </>
          ) : (
            <>
              Make <BrandLogo as="span" className="text-sm font-medium align-baseline" /> truly yours
            </>
          )}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4">
        {sections.map((section, sectionIdx) => (
          <motion.div
            key={section.id}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: sectionIdx * 0.08, duration: 0.5 }}
            className={`glass rounded-2xl p-5 border border-border bg-gradient-to-br ${section.color}`}
          >
            <div className="flex items-start gap-3 mb-4">
              <div className={`p-2.5 rounded-xl ${section.iconBg}`}>
                <section.icon className={`w-4 h-4 ${section.iconColor}`} strokeWidth={1.5} />
              </div>
              <div className="flex-1">
                <h3 className="font-semibold text-foreground text-sm">{section.title}</h3>
                <p className="text-xs text-muted-foreground mt-0.5">{section.subtitle}</p>
              </div>
            </div>

            <div className="space-y-2">
              {section.items.map((item, itemIdx) => (
                <motion.div
                  key={itemIdx}
                  whileHover={{ backgroundColor: "var(--secondary)" }}
                  className="flex items-center justify-between p-3 rounded-xl transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <item.icon className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                    <div>
                      <p className="text-sm text-foreground">{item.label}</p>
                      <p className="text-[11px] text-muted-foreground">{item.description}</p>
                    </div>
                  </div>
                  <div>{item.action}</div>
                </motion.div>
              ))}
            </div>
          </motion.div>
        ))}
      </div>

      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.5 }} className="pt-6 text-center">
        <p className="text-[11px] text-muted-foreground/60">
          <BrandLogo as="span" className="text-[11px] font-medium tracking-[-0.01em] opacity-60" /> v1.0.0 • {language === "ar" ? "صنع بحب" : language === "fr" ? "Conçu avec soin" : "Made with care"}
        </p>
      </motion.div>
    </div>
  )
}
