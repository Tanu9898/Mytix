// Bottom tabs: Home, Explore, My Tickets, Profile.
// The liquid-glass bar (components/GlassTabBar) is drawn next to <Tabs>, not
// inside it: the screens sit in a BlurTargetView so Android 12+ can blur what
// scrolls behind the bar, without blurring the bar itself.
import React, { ComponentRef, useRef } from 'react';
import { View } from 'react-native';
import { Tabs } from 'expo-router';
import { BlurTargetView } from 'expo-blur';
import GlassTabBar from '../../components/GlassTabBar';

export default function TabLayout() {
  const screensRef = useRef<ComponentRef<typeof View>>(null);
  return (
    <View style={{ flex: 1, backgroundColor: '#FFFFFF' }}>
      <BlurTargetView ref={screensRef} style={{ flex: 1 }}>
        <Tabs screenOptions={{ headerShown: false }} tabBar={() => null}>
          <Tabs.Screen name="index" options={{ title: 'Home' }} />
          <Tabs.Screen name="movies" options={{ title: 'Explore' }} />
          <Tabs.Screen name="live" options={{ title: 'My Tickets' }} />
          <Tabs.Screen name="two" options={{ title: 'Profile' }} />
        </Tabs>
      </BlurTargetView>
      <GlassTabBar blurTarget={screensRef} />
    </View>
  );
}
