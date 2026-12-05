plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android { namespace="com.example.notificationbridge"; compileSdk=37
 defaultConfig { applicationId="com.example.notificationbridge"; minSdk=26; targetSdk=37; versionCode=1; versionName="1.0" }
}
dependencies { implementation("io.ably:ably-android:1.8.2"); implementation("androidx.core:core-ktx:1.17.0"); implementation("androidx.appcompat:appcompat:1.7.1") }
