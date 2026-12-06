import java.util.Properties

plugins {
    id("com.android.application")
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
val gasApiUrl = localProperties.getProperty("GAS_API_URL")
    ?: System.getenv("GAS_API_URL")
    ?: ""
val escapedGasApiUrl = gasApiUrl
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")

android {
    namespace = "com.example.notificationbridge"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.notificationbridge"
        minSdk = 26
        targetSdk = 36
        versionCode = 10
        versionName = "1.7.3"
        buildConfigField("String", "GAS_API_URL", "\"$escapedGasApiUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("io.ably:ably-android:1.8.2")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("com.google.zxing:core:3.5.3")
}
