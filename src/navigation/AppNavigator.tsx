import React from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import RoleSelectionScreen from '../screens/RoleSelectionScreen';
import OnboardingScreen from '../screens/OnboardingScreen';
import ChildAACScreen from '../screens/ChildAACScreen';
import WelcomeSliderScreen from '../screens/WelcomeSliderScreen';
import SettingsScreen from '../screens/SettingsScreen';
import UserProfileScreen from '../screens/UserProfileScreen';
import AppearanceSettingsScreen from '../screens/AppearanceSettingsScreen';
import VoiceSettingsScreen from '../screens/VoiceSettingsScreen';
import AccessibilitySettingsScreen from '../screens/AccessibilitySettingsScreen';
import ParentVocabularyScreen from '../screens/parent/ParentVocabularyScreen';
import ParentRoutinesScreen from '../screens/parent/ParentRoutinesScreen';
import ParentRoutineDetailScreen from '../screens/parent/ParentRoutineDetailScreen';
import AboutScreen from '../screens/AboutScreen';
import PaywallScreen from '../screens/PaywallScreen';
import ParentBioScreen from '../screens/ParentBioScreen';
import ParentAccessGate from '../components/parent/ParentAccessGate';
import { useAACStore } from '../store/useAACStore';

const Stack = createNativeStackNavigator();

/** Dipakai MessageAlertBridge: tap notifikasi membuka layar pesan. */
export const navigationRef = createNavigationContainerRef<any>();

export default function AppNavigator() {
  const role = useAACStore((state) => state.role);
  const childProfile = useAACStore((state) => state.childProfile);
  const parentBio = useAACStore((state) => state.parentBio);
  const hasSeenOnboarding = useAACStore((state) => state.hasSeenOnboarding);

  return (
    <NavigationContainer ref={navigationRef}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!hasSeenOnboarding ? (
          <Stack.Screen name="WelcomeSlider" component={WelcomeSliderScreen} />
        ) : role === 'None' ? (
          <Stack.Screen name="RoleSelection" component={RoleSelectionScreen} />
        ) : role === 'Child' ? (
          !childProfile ? (
            <Stack.Screen name="Onboarding" component={OnboardingScreen} />
          ) : (
            <>
              <Stack.Screen name="ChildAAC" component={ChildAACScreen} />
              <Stack.Screen name="Settings" component={SettingsScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="UserProfile" component={UserProfileScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="AppearanceSettings" component={AppearanceSettingsScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="VoiceSettings" component={VoiceSettingsScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="AccessibilitySettings" component={AccessibilitySettingsScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="AboutScreen" component={AboutScreen} options={{ animation: 'slide_from_right' }} />
              <Stack.Screen name="Paywall" component={PaywallScreen} options={{ presentation: 'modal' }} />
            </>
          )
        ) : !parentBio ? (
          <Stack.Screen name="ParentBioOnboarding" component={ParentBioScreen} />
        ) : (
          <>
            {/* Strict-Parent entry guard: the dashboard only mounts through
                this gate, so an expired entitlement (or a role re-selection
                on an expired device) can never reach the tabs — including
                the fresh-install 'unknown' phase (verifying → one refresh,
                then lock/grant). */}
            <Stack.Screen name="ParentDashboard" component={ParentAccessGate} />
            {/* The Settings sub-screens MUST be registered at the Root Stack level 
                so they render Full Screen, hiding the Bottom Tabs when pushed */}
            <Stack.Screen name="UserProfile" component={UserProfileScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ParentBio" component={ParentBioScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="AppearanceSettings" component={AppearanceSettingsScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="VoiceSettings" component={VoiceSettingsScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="AccessibilitySettings" component={AccessibilitySettingsScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ParentVocabulary" component={ParentVocabularyScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ParentRoutines" component={ParentRoutinesScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ParentRoutineDetail" component={ParentRoutineDetailScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="AboutScreen" component={AboutScreen} options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="Paywall" component={PaywallScreen} options={{ presentation: 'modal' }} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
