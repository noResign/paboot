package com.noresign.paboot.di

import com.noresign.paboot.data.local.SecretStore
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.repository.DaemonApiProvider
import com.noresign.paboot.network.daemon.PabootStream
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object AppModule {

    @Provides
    @Singleton
    fun provideSettingsStore(): SettingsStore = SettingsStore

    @Provides
    @Singleton
    fun provideSecretStore(): SecretStore = SecretStore

    @Provides
    @Singleton
    fun provideDaemonApiProvider(): DaemonApiProvider = DaemonApiProvider.default

    @Provides
    @Singleton
    fun providePabootStream(): PabootStream = PabootStream.default
}
