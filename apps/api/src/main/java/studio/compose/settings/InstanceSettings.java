package studio.compose.settings;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "instance_settings")
class InstanceSettings {
    @Id
    short id;
    @Version
    long revision;
    @JdbcTypeCode(SqlTypes.JSON)
    Preferences preferences;

    record Preferences(String language, String theme, String panel) {}
}
