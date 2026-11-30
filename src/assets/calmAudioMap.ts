import type { AppLanguage } from '../i18n';

export type CalmVoiceCue = 'intro' | 'inhale' | 'hold' | 'exhale';

/**
 * Bundled soft Gemini TTS narrator clips (id-id-tutor-1 / sulafat) and warm
 * seamless ambient breathing pad for CalmModeModal — 100% offline-ready,
 * zero latency, zero API cost at runtime.
 */
export const CALM_AMBIENT_PAD = require('../../assets/audio/calm/ambient_pad.mp3');

const CALM_VOICE_CLIPS: Record<AppLanguage, Record<CalmVoiceCue, any>> = {
  id: {
    intro: require('../../assets/audio/calm/calm_intro_id.mp3'),
    inhale: require('../../assets/audio/calm/calm_inhale_id.mp3'),
    hold: require('../../assets/audio/calm/calm_hold_id.mp3'),
    exhale: require('../../assets/audio/calm/calm_exhale_id.mp3'),
  },
  en: {
    intro: require('../../assets/audio/calm/calm_intro_en.mp3'),
    inhale: require('../../assets/audio/calm/calm_inhale_en.mp3'),
    hold: require('../../assets/audio/calm/calm_hold_en.mp3'),
    exhale: require('../../assets/audio/calm/calm_exhale_en.mp3'),
  },
  ms: {
    intro: require('../../assets/audio/calm/calm_intro_ms.mp3'),
    inhale: require('../../assets/audio/calm/calm_inhale_ms.mp3'),
    hold: require('../../assets/audio/calm/calm_hold_ms.mp3'),
    exhale: require('../../assets/audio/calm/calm_exhale_ms.mp3'),
  },
  zh: {
    intro: require('../../assets/audio/calm/calm_intro_zh.mp3'),
    inhale: require('../../assets/audio/calm/calm_inhale_zh.mp3'),
    hold: require('../../assets/audio/calm/calm_hold_zh.mp3'),
    // Voiceless cue: ambient pad + on-screen text carry the exhale phase.
    exhale: null,
  },
};

export function getCalmVoiceClip(lang: AppLanguage, cue: CalmVoiceCue): any | null {
  return (CALM_VOICE_CLIPS[lang] ?? CALM_VOICE_CLIPS.id)[cue] ?? null;
}
