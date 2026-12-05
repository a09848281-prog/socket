import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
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
    compileSdk = 37

    defaultConfig {
        applicationId = "com.example.notificationbridge"
        minSdk = 26
        targetSdk = 37
        versionCode = 2
        versionName = "0.2.0"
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
}
