const fs = require('node:fs');
const path = require('node:path');
const {
  withAppBuildGradle,
  withMainApplication,
  withDangerousMod,
} = require('expo/config-plugins');

const PLAY_REFERRER_DEP =
  'implementation("com.android.installreferrer:installreferrer:2.2")';

const MODULE_KT = `package id.sensoria.aac

import android.os.RemoteException
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class PlayInstallReferrerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "PlayInstallReferrer"

    @ReactMethod
    fun getReferrerAsync(promise: Promise) {
        val ctx = reactApplicationContext
        val client = try {
            InstallReferrerClient.newBuilder(ctx).build()
        } catch (e: Throwable) {
            promise.resolve(null)
            return
        }

        var settled = false
        try {
            client.startConnection(object : InstallReferrerStateListener {
                override fun onInstallReferrerSetupFinished(responseCode: Int) {
                    if (settled) return
                    settled = true
                    try {
                        if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                            val raw = client.installReferrer?.installReferrer
                            promise.resolve(raw)
                        } else {
                            promise.resolve(null)
                        }
                    } catch (_: RemoteException) {
                        promise.resolve(null)
                    } catch (_: Throwable) {
                        promise.resolve(null)
                    } finally {
                        try {
                            client.endConnection()
                        } catch (_: Throwable) {
                        }
                    }
                }

                override fun onInstallReferrerServiceDisconnected() {
                    if (!settled) {
                        settled = true
                        promise.resolve(null)
                    }
                }
            })
        } catch (_: Throwable) {
            if (!settled) {
                settled = true
                promise.resolve(null)
            }
        }
    }
}
`;

const PACKAGE_KT = `package id.sensoria.aac

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PlayInstallReferrerPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(PlayInstallReferrerModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
`;

function withPlayInstallReferrer(config) {
  config = withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('com.android.installreferrer:installreferrer')) {
      mod.modResults.contents = mod.modResults.contents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    ${PLAY_REFERRER_DEP}`,
      );
    }
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const pkgDir = path.join(
        mod.modRequest.platformProjectRoot,
        'app/src/main/java/id/sensoria/aac',
      );
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, 'PlayInstallReferrerModule.kt'), MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(pkgDir, 'PlayInstallReferrerPackage.kt'), PACKAGE_KT, 'utf8');
      return mod;
    },
  ]);

  config = withMainApplication(config, (mod) => {
    if (!mod.modResults.contents.includes('PlayInstallReferrerPackage()')) {
      mod.modResults.contents = mod.modResults.contents.replace(
        /PackageList\(this\)\.packages\.apply\s*\{/,
        'PackageList(this).packages.apply {\n              add(PlayInstallReferrerPackage())',
      );
    }
    return mod;
  });

  return config;
}

module.exports = withPlayInstallReferrer;
